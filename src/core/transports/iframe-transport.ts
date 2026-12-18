import { parseSandboxToHostMessage } from "../protocol";
import type { HostToSandboxMessage, RunnerExitCode, SandboxConfig, SandboxToHostMessage } from "../types";
import { RUNNER_EXIT_CODES } from "../types";
import type { RunnerTransport, TransportEvent, TransportRunParams } from "./types";

const DEFAULT_SANDBOX_READY_TIMEOUT_MS = 10_000;
const FORCE_DESTROY_EXTRA_MS = 300;

export class IframeSandboxTransport implements RunnerTransport {
  private readonly sandboxUrl: string;
  private readonly expectedOrigin: string;
  private readonly sandboxAttr: string;
  private readonly readyTimeoutMs: number;
  private readonly container: HTMLElement | undefined;

  private iframe: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private sandboxReady = false;
  private pendingStart: TransportRunParams | null = null;
  private onEvent: ((event: TransportEvent) => void) | null = null;
  private running = false;
  private stoppingCode: RunnerExitCode | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  private forceDestroyTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  private readonly handleWindowMessage = (event: MessageEvent<unknown>): void => {
    if (this.disposed || !this.iframe) return;
    if (event.source !== this.iframe.contentWindow) return;
    if (event.origin !== this.expectedOrigin) return;

    const parsed = parseSandboxToHostMessage(event.data);
    if (!parsed || parsed.type !== "sandbox-ready") return;

    this.completeHandshake();
  };

  constructor(config: SandboxConfig) {
    const resolvedUrl = new URL(config.url, globalThis.location.href);
    const isCrossOrigin = resolvedUrl.origin !== globalThis.location.origin;

    if (config.allowSameOriginOnCrossOrigin && !isCrossOrigin) {
      throw new Error(
        "allowSameOriginOnCrossOrigin cannot be enabled when sandbox URL shares the host origin",
      );
    }

    const allowSameOrigin = Boolean(config.allowSameOriginOnCrossOrigin && isCrossOrigin);
    const parentOrigin =
      config.allowedParentOrigin ??
      (globalThis.location.origin !== "null" ? globalThis.location.origin : undefined);

    if (parentOrigin) {
      const hashParams = new URLSearchParams(
        resolvedUrl.hash.startsWith("#") ? resolvedUrl.hash.slice(1) : resolvedUrl.hash,
      );
      if (!hashParams.has("parentOrigin")) {
        hashParams.set("parentOrigin", parentOrigin);
        resolvedUrl.hash = hashParams.toString();
      }
    }

    this.sandboxUrl = resolvedUrl.toString();
    this.sandboxAttr = allowSameOrigin ? "allow-scripts allow-same-origin" : "allow-scripts";
    this.expectedOrigin = config.expectedOrigin ?? (allowSameOrigin ? resolvedUrl.origin : "null");
    this.readyTimeoutMs = config.readyTimeoutMs ?? DEFAULT_SANDBOX_READY_TIMEOUT_MS;
    this.container = config.container;

    globalThis.addEventListener("message", this.handleWindowMessage);
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(params: TransportRunParams, onEvent: (event: TransportEvent) => void): void {
    if (this.disposed || this.running) return;

    this.running = true;
    this.stoppingCode = null;
    this.onEvent = onEvent;
    this.pendingStart = params;

    if (this.sandboxReady && this.port) {
      this.dispatchPendingStart();
      return;
    }

    this.mountIframe();
  }

  sendInput(line: string): boolean {
    if (this.disposed || !this.running || !this.port) return false;
    this.postToSandbox({ type: "stdin-line", line });
    return true;
  }

  sendEof(): boolean {
    if (this.disposed || !this.running || !this.port) return false;
    this.postToSandbox({ type: "stdin-eof" });
    return true;
  }

  stop(code: RunnerExitCode): void {
    if (!this.running || this.stoppingCode !== null) return;
    this.stoppingCode = code;

    if (!this.sandboxReady || !this.port) {
      this.forceResetSandbox(code);
      return;
    }

    this.postToSandbox({ type: "stop", code });
    const graceMs = (this.pendingStart?.stopGraceMs ?? 500) + FORCE_DESTROY_EXTRA_MS;
    this.forceDestroyTimer = globalThis.setTimeout(() => {
      this.forceResetSandbox(this.stoppingCode ?? RUNNER_EXIT_CODES.USER_STOPPED);
    }, graceMs);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    globalThis.removeEventListener("message", this.handleWindowMessage);
    this.destroyIframe();
    this.onEvent = null;
    this.running = false;
  }

  private mountIframe(): void {
    this.destroyIframe();

    const mountTarget = this.container ?? document.body;
    if (!mountTarget) {
      this.failStart("Sandbox container is unavailable");
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", this.sandboxAttr);
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.style.display = "none";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.src = this.sandboxUrl;

    this.iframe = iframe;
    this.readyTimer = globalThis.setTimeout(() => {
      this.failStart("Sandbox iframe did not initialize in time");
    }, this.readyTimeoutMs);

    mountTarget.appendChild(iframe);
  }

  private completeHandshake(): void {
    if (!this.iframe?.contentWindow || this.sandboxReady) return;

    if (this.readyTimer !== undefined) {
      globalThis.clearTimeout(this.readyTimer);
      this.readyTimer = undefined;
    }

    const channel = new MessageChannel();
    channel.port1.onmessage = (portEvent: MessageEvent<unknown>) => {
      if (this.disposed) return;
      const parsed = parseSandboxToHostMessage(portEvent.data);
      if (!parsed) return;
      this.handleSandboxMessage(parsed);
    };

    const targetOrigin = this.expectedOrigin === "null" ? "*" : this.expectedOrigin;
    this.iframe.contentWindow.postMessage({ type: "sandbox-init" }, targetOrigin, [channel.port2]);

    this.port = channel.port1;
    this.sandboxReady = true;
    this.dispatchPendingStart();
  }

  private dispatchPendingStart(): void {
    if (!this.pendingStart || !this.port) return;
    const params = this.pendingStart;
    this.postToSandbox({
      type: "run",
      language: params.language,
      code: params.code,
      stdin: params.stdin,
    });
  }

  private handleSandboxMessage(message: SandboxToHostMessage): void {
    switch (message.type) {
      case "sandbox-ready":
        break;
      case "ready":
        this.onEvent?.({ type: "ready" });
        break;
      case "stdout":
        this.onEvent?.({ type: "stdout", text: message.text });
        break;
      case "stderr":
        this.onEvent?.({ type: "stderr", text: message.text });
        break;
      case "input-needed":
        this.onEvent?.({ type: "input-needed" });
        break;
      case "input-consumed":
        this.onEvent?.({ type: "input-consumed" });
        break;
      case "status":
        this.onEvent?.({ type: "status", status: message.status, code: message.code });
        break;
      case "error":
        this.onEvent?.({ type: "error", message: message.message });
        break;
      case "done":
        this.finishRun(this.stoppingCode ?? message.code);
        break;
    }
  }

  private postToSandbox(message: HostToSandboxMessage): void {
    this.port?.postMessage(message);
  }

  private finishRun(code: RunnerExitCode): void {
    if (this.forceDestroyTimer !== undefined) {
      globalThis.clearTimeout(this.forceDestroyTimer);
      this.forceDestroyTimer = undefined;
    }
    this.running = false;
    this.stoppingCode = null;
    this.pendingStart = null;
    const callback = this.onEvent;
    this.onEvent = null;
    callback?.({ type: "done", code });
  }

  private forceResetSandbox(code: RunnerExitCode): void {
    this.destroyIframe();
    this.finishRun(code);
  }

  private failStart(reason: string): void {
    this.destroyIframe();
    const callback = this.onEvent;
    this.running = false;
    this.stoppingCode = null;
    this.pendingStart = null;
    this.onEvent = null;
    callback?.({ type: "error", message: reason });
    callback?.({ type: "done", code: RUNNER_EXIT_CODES.SANDBOX_ERROR });
  }

  private destroyIframe(): void {
    if (this.readyTimer !== undefined) {
      globalThis.clearTimeout(this.readyTimer);
      this.readyTimer = undefined;
    }
    if (this.forceDestroyTimer !== undefined) {
      globalThis.clearTimeout(this.forceDestroyTimer);
      this.forceDestroyTimer = undefined;
    }
    if (this.port) {
      this.port.onmessage = null;
      this.port.close();
      this.port = null;
    }
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.sandboxReady = false;
  }
}
