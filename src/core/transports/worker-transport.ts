import { parseWorkerEvent } from "../protocol";
import type {
  RunWorkerMessage,
  RunnerExitCode,
  RunnerWorkerEvent,
  StdinMode,
  WarmupWorkerMessage,
} from "../types";
import { RUNNER_EXIT_CODES } from "../types";
import type { RunnerTransport, TransportEvent, TransportRunParams } from "./types";

const INPUT_STATE_IDLE = 0;
const INPUT_STATE_READY = 1;
const INPUT_STATE_EOF = 2;

export interface WorkerTransportConfig {
  createWorker?: () => Worker;
  workerUrl?: string | URL;
  enableServiceWorkerStdin?: boolean;
  serviceWorkerUrl?: string;
  warmupPython?: boolean;
}

export function parseStdinLines(stdin: string | readonly string[]): string[] {
  if (typeof stdin !== "string") {
    return [...stdin];
  }
  if (stdin.length === 0) {
    return [];
  }
  const normalized = stdin.replace(/\r\n/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

function createSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function ensureServiceWorkerController(swUrl: string): Promise<ServiceWorker | null> {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !globalThis.isSecureContext
  ) {
    return null;
  }

  try {
    await navigator.serviceWorker.register(swUrl, { scope: "/" });
    const registration = await navigator.serviceWorker.ready;
    return navigator.serviceWorker.controller ?? registration.active ?? null;
  } catch {
    return null;
  }
}

export class WorkerTransport implements RunnerTransport {
  private readonly createWorker: () => Worker;
  private readonly enableServiceWorkerStdin: boolean;
  private readonly serviceWorkerUrl: string;
  private readonly warmupPython: boolean;
  private readonly encoder = new TextEncoder();

  private activeWorker: Worker | null = null;
  private standbyWorker: Worker | null = null;
  private standbyLanguage: string | null = null;
  private standbyTimer: ReturnType<typeof setTimeout> | undefined;

  private onEvent: ((event: TransportEvent) => void) | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;

  private activeLanguage = "python";
  private stdinMode: StdinMode = "batch";
  private maxInputBytes = 16_384;
  private stopGraceMs = 500;
  private stoppingCode: RunnerExitCode | null = null;
  private runToken = 0;

  private inputControl: Int32Array | null = null;
  private inputData: Uint8Array | null = null;
  private interruptBuffer: Int32Array | null = null;

  private swSessionId: string | null = null;
  private swController: ServiceWorker | null = null;
  private awaitingSwSeq: number | null = null;
  private disposed = false;

  constructor(config: WorkerTransportConfig = {}) {
    if (config.createWorker) {
      this.createWorker = config.createWorker;
    } else if (config.workerUrl) {
      const workerUrl = config.workerUrl;
      this.createWorker = () => new Worker(workerUrl, { type: "classic" });
    } else {
      this.createWorker = () => {
        throw new Error(
          "WorkerTransport requires either createWorker or workerUrl when running outside sandbox mode",
        );
      };
    }
    this.enableServiceWorkerStdin = config.enableServiceWorkerStdin ?? false;
    this.serviceWorkerUrl = config.serviceWorkerUrl ?? "/runner-stdin-sw.js";
    this.warmupPython = config.warmupPython ?? false;

    if (this.warmupPython) {
      this.scheduleStandbyWarmup("python");
    }
  }

  get isRunning(): boolean {
    return this.activeWorker !== null;
  }

  warmup(language = "python"): void {
    if (this.disposed) return;
    if (this.standbyWorker && this.standbyLanguage === language) return;

    this.disposeStandbyWorker();

    const worker = this.createWorker();
    this.standbyWorker = worker;
    this.standbyLanguage = language;

    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (worker !== this.standbyWorker) return;
      const parsed = parseWorkerEvent(event.data);
      if (parsed?.type === "warmed") {
        // Standby worker is warmed and waiting cleanly for the next run.
      }
    };

    worker.onerror = () => {
      if (worker !== this.standbyWorker) return;
      this.disposeStandbyWorker();
    };

    worker.postMessage({
      type: "warmup",
      language,
    } satisfies WarmupWorkerMessage);
  }

  start(params: TransportRunParams, onEvent: (event: TransportEvent) => void): void {
    if (this.disposed || this.activeWorker) return;

    this.onEvent = onEvent;
    this.activeLanguage = params.language;
    this.maxInputBytes = params.maxInputBytes;
    this.stopGraceMs = params.stopGraceMs;
    this.stoppingCode = null;
    this.awaitingSwSeq = null;
    this.runToken += 1;
    const currentRunToken = this.runToken;

    const hasPreloadedStdin = params.stdin !== undefined;
    const hasSab = globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";

    if (hasPreloadedStdin) {
      this.launchWorker(params, "batch", parseStdinLines(params.stdin!), hasSab);
      return;
    }

    if (hasSab) {
      this.launchWorker(params, "sab", undefined, true);
      return;
    }

    if (this.enableServiceWorkerStdin) {
      void this.startWithServiceWorkerFallback(params, currentRunToken);
      return;
    }

    this.launchWorker(params, "batch", [], false);
  }

  sendInput(line: string): boolean {
    if (this.disposed || !this.activeWorker) return false;

    const encoded = this.encoder.encode(line);
    if (encoded.byteLength > this.maxInputBytes) {
      this.onEvent?.({ type: "status", status: "Рядок вводу задовгий" });
      return false;
    }

    if (this.stdinMode === "sab") {
      if (!this.inputControl || !this.inputData) return false;
      if (Atomics.load(this.inputControl, 0) !== INPUT_STATE_IDLE) {
        this.onEvent?.({ type: "status", status: "Дочекайтеся, поки програма прочитає попередній рядок" });
        return false;
      }
      this.inputData.set(encoded);
      Atomics.store(this.inputControl, 1, encoded.byteLength);
      Atomics.store(this.inputControl, 0, INPUT_STATE_READY);
      Atomics.notify(this.inputControl, 0);
      return true;
    }

    if (this.stdinMode === "sw-xhr") {
      if (this.awaitingSwSeq === null || !this.swSessionId || !this.swController) {
        return false;
      }
      this.swController.postMessage({
        type: "sw-stdin-response",
        session: this.swSessionId,
        seq: this.awaitingSwSeq,
        eof: false,
        line,
      });
      this.awaitingSwSeq = null;
      return true;
    }

    return false;
  }

  sendEof(): boolean {
    if (this.disposed || !this.activeWorker) return false;

    if (this.stdinMode === "sab") {
      if (!this.inputControl || Atomics.load(this.inputControl, 0) !== INPUT_STATE_IDLE) {
        return false;
      }
      Atomics.store(this.inputControl, 0, INPUT_STATE_EOF);
      Atomics.notify(this.inputControl, 0);
      this.onEvent?.({ type: "status", status: "Кінець вводу" });
      return true;
    }

    if (this.stdinMode === "sw-xhr") {
      if (this.awaitingSwSeq === null || !this.swSessionId || !this.swController) {
        return false;
      }
      this.swController.postMessage({
        type: "sw-stdin-response",
        session: this.swSessionId,
        seq: this.awaitingSwSeq,
        eof: true,
      });
      this.awaitingSwSeq = null;
      this.onEvent?.({ type: "status", status: "Кінець вводу" });
      return true;
    }

    return false;
  }

  stop(code: RunnerExitCode): void {
    if (!this.activeWorker) {
      this.runToken += 1;
      return;
    }
    if (this.stoppingCode !== null) return;

    this.stoppingCode = code;

    if (this.stdinMode === "sw-xhr" && this.swSessionId && this.swController) {
      this.swController.postMessage({ type: "sw-stdin-cancel", session: this.swSessionId });
    }

    if (this.activeLanguage === "python" && this.interruptBuffer && this.inputControl) {
      Atomics.store(this.interruptBuffer, 0, 2);
      Atomics.notify(this.inputControl, 0);
      this.stopTimer = globalThis.setTimeout(() => {
        this.finish(this.stoppingCode ?? RUNNER_EXIT_CODES.USER_STOPPED);
      }, this.stopGraceMs);
      return;
    }

    this.finish(code);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runToken += 1;
    this.clearStandbyTimer();
    this.disposeStandbyWorker();
    this.cleanupWorker();
    this.onEvent = null;
  }

  private scheduleStandbyWarmup(language: string): void {
    if (this.disposed || this.standbyTimer !== undefined) return;
    this.standbyTimer = globalThis.setTimeout(() => {
      this.standbyTimer = undefined;
      this.warmup(language);
    }, 0);
  }

  private clearStandbyTimer(): void {
    if (this.standbyTimer !== undefined) {
      globalThis.clearTimeout(this.standbyTimer);
      this.standbyTimer = undefined;
    }
  }

  private disposeStandbyWorker(): void {
    if (this.standbyWorker) {
      this.standbyWorker.onmessage = null;
      this.standbyWorker.onerror = null;
      this.standbyWorker.terminate();
      this.standbyWorker = null;
    }
    this.standbyLanguage = null;
  }

  private acquireWorker(language: string): Worker {
    if (this.standbyWorker && this.standbyLanguage === language) {
      const worker = this.standbyWorker;
      this.standbyWorker = null;
      this.standbyLanguage = null;
      return worker;
    }
    return this.createWorker();
  }

  private async startWithServiceWorkerFallback(
    params: TransportRunParams,
    token: number,
  ): Promise<void> {
    const controller = await ensureServiceWorkerController(this.serviceWorkerUrl);
    if (this.disposed || token !== this.runToken) return;

    if (controller) {
      this.swController = controller;
      this.swSessionId = createSessionId();
      this.launchWorker(params, "sw-xhr", undefined, false);
      return;
    }

    this.launchWorker(params, "batch", [], false);
  }

  private launchWorker(
    params: TransportRunParams,
    stdinMode: StdinMode,
    stdinLines: string[] | undefined,
    allocateSab: boolean,
  ): void {
    if (this.disposed) return;

    this.stdinMode = stdinMode;

    let sharedInputControl: SharedArrayBuffer | undefined;
    let sharedInputData: SharedArrayBuffer | undefined;
    let sharedInterruptBuffer: SharedArrayBuffer | undefined;

    if (allocateSab && typeof SharedArrayBuffer !== "undefined") {
      sharedInterruptBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
      this.interruptBuffer = new Int32Array(sharedInterruptBuffer);

      if (stdinMode === "sab") {
        sharedInputControl = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
        sharedInputData = new SharedArrayBuffer(params.maxInputBytes);
        this.inputControl = new Int32Array(sharedInputControl);
        this.inputData = new Uint8Array(sharedInputData);
      } else {
        sharedInputControl = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
        this.inputControl = new Int32Array(sharedInputControl);
        this.inputData = null;
      }
    } else {
      this.inputControl = null;
      this.inputData = null;
      this.interruptBuffer = null;
    }

    const worker = this.acquireWorker(this.activeLanguage);
    this.activeWorker = worker;

    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (worker !== this.activeWorker) return;
      const parsed = parseWorkerEvent(event.data);
      if (!parsed) return;
      this.handleWorkerEvent(parsed);
    };

    worker.onerror = (event: ErrorEvent) => {
      if (worker !== this.activeWorker) return;
      this.onEvent?.({ type: "error", message: `Помилка worker: ${event.message}` });
      this.finish(RUNNER_EXIT_CODES.WORKER_ERROR);
    };

    worker.postMessage({
      type: "run",
      language: this.activeLanguage,
      code: params.code,
      stdinMode,
      stdinLines,
      swSessionId: this.swSessionId ?? undefined,
      inputControl: sharedInputControl,
      inputData: sharedInputData,
      interruptBuffer: sharedInterruptBuffer,
    } satisfies RunWorkerMessage);
  }

  private handleWorkerEvent(event: RunnerWorkerEvent): void {
    switch (event.type) {
      case "warmed":
        break;
      case "ready":
        this.onEvent?.({ type: "ready" });
        break;
      case "stdout":
        this.onEvent?.({ type: "stdout", text: event.text });
        break;
      case "stderr":
        this.onEvent?.({ type: "stderr", text: event.text });
        break;
      case "input-needed":
        if (this.stdinMode === "sw-xhr") {
          this.awaitingSwSeq = event.seq ?? null;
        }
        this.onEvent?.({ type: "input-needed" });
        break;
      case "input-consumed":
        this.onEvent?.({ type: "input-consumed" });
        break;
      case "output-limit":
        this.finish(RUNNER_EXIT_CODES.OUTPUT_LIMIT);
        break;
      case "error":
        this.onEvent?.({ type: "error", message: event.text });
        break;
      case "done":
        this.finish(this.stoppingCode ?? event.code);
        break;
    }
  }

  private finish(code: RunnerExitCode): void {
    const callback = this.onEvent;
    this.cleanupWorker();
    callback?.({ type: "done", code });
  }

  private cleanupWorker(): void {
    if (this.stopTimer !== undefined) {
      globalThis.clearTimeout(this.stopTimer);
      this.stopTimer = undefined;
    }
    if (this.stdinMode === "sw-xhr" && this.swSessionId && this.swController) {
      this.swController.postMessage({ type: "sw-stdin-cancel", session: this.swSessionId });
    }
    const usedLanguage = this.activeLanguage;
    this.activeWorker?.terminate();
    this.activeWorker = null;
    this.inputControl = null;
    this.inputData = null;
    this.interruptBuffer = null;
    this.stoppingCode = null;
    this.swSessionId = null;
    this.swController = null;
    this.awaitingSwSeq = null;
    this.onEvent = null;

    if (this.warmupPython && usedLanguage === "python" && !this.disposed) {
      this.scheduleStandbyWarmup("python");
    }
  }
}
