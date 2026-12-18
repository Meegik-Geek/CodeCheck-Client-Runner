import {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  DEFAULT_MAX_CODE_BYTES,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_STOP_GRACE_MS,
} from "./constants";
import { IframeSandboxTransport } from "./transports/iframe-transport";
import type { RunnerTransport, TransportEvent } from "./transports/types";
import { WorkerTransport } from "./transports/worker-transport";
import type {
  RunOptions,
  RunnerConfig,
  RunnerEventListener,
  RunnerEventMap,
  RunnerEventType,
  RunnerExitCode,
} from "./types";
import { RUNNER_EXIT_CODES } from "./types";

type ExecutionPhase = "idle" | "starting" | "running" | "stopping";

const EXIT_STATUS_LABELS: Record<RunnerExitCode, string> = {
  [RUNNER_EXIT_CODES.COMPLETED]: "Завершено",
  [RUNNER_EXIT_CODES.INTERRUPTED]: "Перервано",
  [RUNNER_EXIT_CODES.COMPILE_ERROR]: "Помилка компіляції",
  [RUNNER_EXIT_CODES.RUNTIME_ERROR]: "Помилка виконання",
  [RUNNER_EXIT_CODES.TIME_LIMIT]: "Завершено: перевищено ліміт часу",
  [RUNNER_EXIT_CODES.OUTPUT_LIMIT]: "Завершено: ліміт виводу",
  [RUNNER_EXIT_CODES.STARTUP_TIMEOUT]: "Помилка: runtime не завантажився вчасно",
  [RUNNER_EXIT_CODES.USER_STOPPED]: "Зупинено користувачем",
  [RUNNER_EXIT_CODES.WORKER_ERROR]: "Помилка",
  [RUNNER_EXIT_CODES.INPUT_TOO_LONG]: "Помилка: рядок stdin задовгий",
  [RUNNER_EXIT_CODES.SANDBOX_ERROR]: "Помилка пісочниці",
};

/**
 * Browser-side code execution orchestrator decoupled from UI/DOM.
 * Delegates execution to either a direct Web Worker or a sandboxed cross-origin iframe.
 */
export class RunnerEngine {
  private readonly maxCodeBytes: number;
  private readonly maxInputBytes: number;
  private readonly maxOutputChars: number;
  private readonly executionTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly stopGraceMs: number;
  private readonly transport: RunnerTransport;
  private readonly encoder = new TextEncoder();

  private readonly listeners = new Map<RunnerEventType, Set<(payload: never) => void>>();

  private executionTimer: ReturnType<typeof setTimeout> | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;

  private phase: ExecutionPhase = "idle";
  private outputLength = 0;
  private outputLimitTriggered = false;
  private stoppingCode: RunnerExitCode | null = null;
  private disposed = false;

  constructor(config: RunnerConfig = {}) {
    this.maxCodeBytes = config.maxCodeBytes ?? DEFAULT_MAX_CODE_BYTES;
    this.maxInputBytes = config.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
    this.maxOutputChars = config.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
    this.executionTimeoutMs = config.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS;
    this.startupTimeoutMs = config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.stopGraceMs = config.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;

    this.transport = config.sandbox
      ? new IframeSandboxTransport(config.sandbox)
      : new WorkerTransport({
          createWorker: config.createWorker,
          workerUrl: config.workerUrl,
          enableServiceWorkerStdin: config.enableServiceWorkerStdin,
          serviceWorkerUrl: config.serviceWorkerUrl,
          warmupPython: config.warmupPython,
        });
  }

  get isRunning(): boolean {
    return this.phase !== "idle" || this.transport.isRunning;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  on<K extends RunnerEventType>(event: K, listener: RunnerEventListener<K>): () => void {
    if (this.disposed) {
      throw new Error("RunnerEngine has been disposed");
    }

    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);

    return () => {
      this.off(event, listener);
    };
  }

  off<K extends RunnerEventType>(event: K, listener: RunnerEventListener<K>): void {
    this.listeners.get(event)?.delete(listener);
  }

  run(options: RunOptions): boolean {
    if (this.disposed) {
      throw new Error("RunnerEngine has been disposed");
    }
    if (this.isRunning) {
      return false;
    }

    const codeBytes = this.encoder.encode(options.code).byteLength;
    if (codeBytes > this.maxCodeBytes) {
      this.emitStatus("Код занадто великий");
      this.emit("error", {
        message: `Помилка: розмір коду (${codeBytes} байт) перевищує ліміт (${this.maxCodeBytes} байт).`,
      });
      return false;
    }

    this.phase = "starting";
    this.outputLength = 0;
    this.outputLimitTriggered = false;
    this.stoppingCode = null;

    this.emitStatus(options.language === "python" ? "Завантажую Python runtime…" : "Запускаю…");
    this.startupTimer = globalThis.setTimeout(
      () => this.stop(RUNNER_EXIT_CODES.STARTUP_TIMEOUT),
      this.startupTimeoutMs,
    );

    this.transport.start(
      {
        language: options.language,
        code: options.code,
        stdin: options.stdin,
        maxInputBytes: this.maxInputBytes,
        maxOutputChars: this.maxOutputChars,
        executionTimeoutMs: this.executionTimeoutMs,
        startupTimeoutMs: this.startupTimeoutMs,
        stopGraceMs: this.stopGraceMs,
      },
      (event) => this.handleTransportEvent(event),
    );

    return true;
  }

  sendInput(line: string): boolean {
    if (this.disposed || this.phase !== "running") {
      return false;
    }
    return this.transport.sendInput(line);
  }

  sendEof(): boolean {
    if (this.disposed || this.phase !== "running") {
      return false;
    }
    return this.transport.sendEof();
  }

  stop(code: RunnerExitCode = RUNNER_EXIT_CODES.USER_STOPPED): void {
    if (!this.isRunning || this.phase === "stopping") return;

    this.phase = "stopping";
    this.stoppingCode = code;
    this.emitStatus("Зупиняю…");
    this.transport.stop(code);
  }

  dispose(): void {
    if (this.disposed) return;

    this.clearTimers();
    this.transport.dispose();
    this.phase = "idle";
    this.stoppingCode = null;

    for (const set of this.listeners.values()) {
      set.clear();
    }
    this.listeners.clear();

    this.disposed = true;
  }

  private handleTransportEvent(event: TransportEvent): void {
    switch (event.type) {
      case "ready":
        if (this.phase !== "starting") return;
        this.phase = "running";
        if (this.startupTimer !== undefined) {
          globalThis.clearTimeout(this.startupTimer);
          this.startupTimer = undefined;
        }
        this.emitStatus("Виконується");
        this.emit("ready", undefined);
        this.executionTimer = globalThis.setTimeout(
          () => this.stop(RUNNER_EXIT_CODES.TIME_LIMIT),
          this.executionTimeoutMs,
        );
        break;
      case "stdout":
        this.handleOutput("stdout", event.text);
        break;
      case "stderr":
        this.handleOutput("stderr", event.text);
        break;
      case "input-needed":
        if (this.phase !== "running") return;
        this.emit("input-needed", undefined);
        break;
      case "input-consumed":
        if (this.phase !== "running") return;
        this.emit("input-consumed", undefined);
        break;
      case "status":
        this.emitStatus(event.status, event.code);
        break;
      case "error":
        this.emit("error", { message: event.message });
        break;
      case "done":
        this.finishExecution(this.stoppingCode ?? event.code);
        break;
    }
  }

  private handleOutput(channel: "stdout" | "stderr", text: string): void {
    const remaining = this.maxOutputChars - this.outputLength;
    if (remaining <= 0) return;

    const visibleText = text.slice(0, remaining);
    this.outputLength += visibleText.length;
    this.emit(channel, { text: visibleText });

    if (visibleText.length < text.length) {
      this.triggerOutputLimit();
    }
  }

  private triggerOutputLimit(): void {
    if (this.outputLimitTriggered) return;
    this.outputLimitTriggered = true;
    this.outputLength = this.maxOutputChars;
    this.emit("stdout", { text: "\n[Вивід обрізано: перевищено ліміт прототипу]\n" });
    this.stop(RUNNER_EXIT_CODES.OUTPUT_LIMIT);
  }

  private finishExecution(code: RunnerExitCode): void {
    if (code === RUNNER_EXIT_CODES.OUTPUT_LIMIT && !this.outputLimitTriggered) {
      this.outputLimitTriggered = true;
      this.emit("stdout", { text: "\n[Вивід обрізано: перевищено ліміт прототипу]\n" });
    }
    this.clearTimers();
    this.phase = "idle";
    this.stoppingCode = null;

    const status = EXIT_STATUS_LABELS[code];
    this.emitStatus(status, code);
    this.emit("done", { code, status });
  }

  private clearTimers(): void {
    if (this.executionTimer !== undefined) {
      globalThis.clearTimeout(this.executionTimer);
      this.executionTimer = undefined;
    }
    if (this.startupTimer !== undefined) {
      globalThis.clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
  }

  private emitStatus(status: string, code?: RunnerExitCode): void {
    this.emit("status", { status, code });
  }

  private emit<K extends RunnerEventType>(event: K, payload: RunnerEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      (listener as unknown as RunnerEventListener<K>)(payload);
    }
  }
}
