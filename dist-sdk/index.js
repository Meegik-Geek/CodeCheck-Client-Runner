var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
const DEFAULT_MAX_CODE_BYTES = 131072;
const DEFAULT_MAX_INPUT_BYTES = 16384;
const DEFAULT_MAX_OUTPUT_CHARS = 1e5;
const DEFAULT_EXECUTION_TIMEOUT_MS = 1e4;
const DEFAULT_STARTUP_TIMEOUT_MS = 6e4;
const DEFAULT_STOP_GRACE_MS = 500;
const RUNNER_EXIT_CODES = {
  COMPLETED: "completed",
  INTERRUPTED: "interrupted",
  COMPILE_ERROR: "compile-error",
  RUNTIME_ERROR: "runtime-error",
  TIME_LIMIT: "time-limit",
  OUTPUT_LIMIT: "output-limit",
  STARTUP_TIMEOUT: "startup-timeout",
  USER_STOPPED: "user-stopped",
  WORKER_ERROR: "worker-error",
  INPUT_TOO_LONG: "input-too-long",
  SANDBOX_ERROR: "sandbox-error"
};
const WORKER_DONE_CODES = {
  COMPLETED: RUNNER_EXIT_CODES.COMPLETED,
  INTERRUPTED: RUNNER_EXIT_CODES.INTERRUPTED,
  COMPILE_ERROR: RUNNER_EXIT_CODES.COMPILE_ERROR,
  RUNTIME_ERROR: RUNNER_EXIT_CODES.RUNTIME_ERROR
};
const VALID_WORKER_DONE_CODES = new Set(Object.values(WORKER_DONE_CODES));
const VALID_RUNNER_EXIT_CODES = new Set(Object.values(RUNNER_EXIT_CODES));
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isWorkerDoneCode(value) {
  return typeof value === "string" && VALID_WORKER_DONE_CODES.has(value);
}
function isRunnerExitCode(value) {
  return typeof value === "string" && VALID_RUNNER_EXIT_CODES.has(value);
}
function parseWorkerEvent(raw) {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") {
    return null;
  }
  switch (raw.type) {
    case "warmed":
    case "ready":
    case "input-consumed":
    case "output-limit":
      return { type: raw.type };
    case "input-needed":
      if (raw.seq !== void 0 && (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 0)) {
        return null;
      }
      return { type: "input-needed", seq: raw.seq };
    case "stdout":
    case "stderr":
    case "error":
      if (typeof raw.text !== "string") return null;
      return { type: raw.type, text: raw.text };
    case "done":
      if (!isWorkerDoneCode(raw.code)) return null;
      return { type: "done", code: raw.code };
    default:
      return null;
  }
}
function parseSandboxToHostMessage(raw) {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") {
    return null;
  }
  switch (raw.type) {
    case "sandbox-ready":
    case "ready":
    case "input-needed":
    case "input-consumed":
      return { type: raw.type };
    case "stdout":
    case "stderr":
      if (typeof raw.text !== "string") return null;
      return { type: raw.type, text: raw.text };
    case "status":
      if (typeof raw.status !== "string") return null;
      if (raw.code !== void 0 && !isRunnerExitCode(raw.code)) return null;
      return { type: "status", status: raw.status, code: raw.code };
    case "error":
      if (typeof raw.message !== "string") return null;
      return { type: "error", message: raw.message };
    case "done":
      if (!isRunnerExitCode(raw.code)) return null;
      return { type: "done", code: raw.code };
    default:
      return null;
  }
}
const DEFAULT_SANDBOX_READY_TIMEOUT_MS = 1e4;
const FORCE_DESTROY_EXTRA_MS = 300;
class IframeSandboxTransport {
  constructor(config) {
    __publicField(this, "sandboxUrl");
    __publicField(this, "expectedOrigin");
    __publicField(this, "sandboxAttr");
    __publicField(this, "readyTimeoutMs");
    __publicField(this, "container");
    __publicField(this, "iframe", null);
    __publicField(this, "port", null);
    __publicField(this, "sandboxReady", false);
    __publicField(this, "pendingStart", null);
    __publicField(this, "onEvent", null);
    __publicField(this, "running", false);
    __publicField(this, "stoppingCode", null);
    __publicField(this, "readyTimer");
    __publicField(this, "forceDestroyTimer");
    __publicField(this, "disposed", false);
    __publicField(this, "handleWindowMessage", (event) => {
      if (this.disposed || !this.iframe) return;
      if (event.source !== this.iframe.contentWindow) return;
      if (event.origin !== this.expectedOrigin) return;
      const parsed = parseSandboxToHostMessage(event.data);
      if (!parsed || parsed.type !== "sandbox-ready") return;
      this.completeHandshake();
    });
    const resolvedUrl = new URL(config.url, globalThis.location.href);
    const isCrossOrigin = resolvedUrl.origin !== globalThis.location.origin;
    if (config.allowSameOriginOnCrossOrigin && !isCrossOrigin) {
      throw new Error(
        "allowSameOriginOnCrossOrigin cannot be enabled when sandbox URL shares the host origin"
      );
    }
    const allowSameOrigin = Boolean(config.allowSameOriginOnCrossOrigin && isCrossOrigin);
    const parentOrigin = config.allowedParentOrigin ?? (globalThis.location.origin !== "null" ? globalThis.location.origin : void 0);
    if (parentOrigin) {
      const hashParams = new URLSearchParams(
        resolvedUrl.hash.startsWith("#") ? resolvedUrl.hash.slice(1) : resolvedUrl.hash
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
  get isRunning() {
    return this.running;
  }
  start(params, onEvent) {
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
  sendInput(line) {
    if (this.disposed || !this.running || !this.port) return false;
    this.postToSandbox({ type: "stdin-line", line });
    return true;
  }
  sendEof() {
    if (this.disposed || !this.running || !this.port) return false;
    this.postToSandbox({ type: "stdin-eof" });
    return true;
  }
  stop(code) {
    var _a;
    if (!this.running || this.stoppingCode !== null) return;
    this.stoppingCode = code;
    if (!this.sandboxReady || !this.port) {
      this.forceResetSandbox(code);
      return;
    }
    this.postToSandbox({ type: "stop", code });
    const graceMs = (((_a = this.pendingStart) == null ? void 0 : _a.stopGraceMs) ?? 500) + FORCE_DESTROY_EXTRA_MS;
    this.forceDestroyTimer = globalThis.setTimeout(() => {
      this.forceResetSandbox(this.stoppingCode ?? RUNNER_EXIT_CODES.USER_STOPPED);
    }, graceMs);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    globalThis.removeEventListener("message", this.handleWindowMessage);
    this.destroyIframe();
    this.onEvent = null;
    this.running = false;
  }
  mountIframe() {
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
  completeHandshake() {
    var _a;
    if (!((_a = this.iframe) == null ? void 0 : _a.contentWindow) || this.sandboxReady) return;
    if (this.readyTimer !== void 0) {
      globalThis.clearTimeout(this.readyTimer);
      this.readyTimer = void 0;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (portEvent) => {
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
  dispatchPendingStart() {
    if (!this.pendingStart || !this.port) return;
    const params = this.pendingStart;
    this.postToSandbox({
      type: "run",
      language: params.language,
      code: params.code,
      stdin: params.stdin
    });
  }
  handleSandboxMessage(message) {
    var _a, _b, _c, _d, _e, _f, _g;
    switch (message.type) {
      case "sandbox-ready":
        break;
      case "ready":
        (_a = this.onEvent) == null ? void 0 : _a.call(this, { type: "ready" });
        break;
      case "stdout":
        (_b = this.onEvent) == null ? void 0 : _b.call(this, { type: "stdout", text: message.text });
        break;
      case "stderr":
        (_c = this.onEvent) == null ? void 0 : _c.call(this, { type: "stderr", text: message.text });
        break;
      case "input-needed":
        (_d = this.onEvent) == null ? void 0 : _d.call(this, { type: "input-needed" });
        break;
      case "input-consumed":
        (_e = this.onEvent) == null ? void 0 : _e.call(this, { type: "input-consumed" });
        break;
      case "status":
        (_f = this.onEvent) == null ? void 0 : _f.call(this, { type: "status", status: message.status, code: message.code });
        break;
      case "error":
        (_g = this.onEvent) == null ? void 0 : _g.call(this, { type: "error", message: message.message });
        break;
      case "done":
        this.finishRun(this.stoppingCode ?? message.code);
        break;
    }
  }
  postToSandbox(message) {
    var _a;
    (_a = this.port) == null ? void 0 : _a.postMessage(message);
  }
  finishRun(code) {
    if (this.forceDestroyTimer !== void 0) {
      globalThis.clearTimeout(this.forceDestroyTimer);
      this.forceDestroyTimer = void 0;
    }
    this.running = false;
    this.stoppingCode = null;
    this.pendingStart = null;
    const callback = this.onEvent;
    this.onEvent = null;
    callback == null ? void 0 : callback({ type: "done", code });
  }
  forceResetSandbox(code) {
    this.destroyIframe();
    this.finishRun(code);
  }
  failStart(reason) {
    this.destroyIframe();
    const callback = this.onEvent;
    this.running = false;
    this.stoppingCode = null;
    this.pendingStart = null;
    this.onEvent = null;
    callback == null ? void 0 : callback({ type: "error", message: reason });
    callback == null ? void 0 : callback({ type: "done", code: RUNNER_EXIT_CODES.SANDBOX_ERROR });
  }
  destroyIframe() {
    if (this.readyTimer !== void 0) {
      globalThis.clearTimeout(this.readyTimer);
      this.readyTimer = void 0;
    }
    if (this.forceDestroyTimer !== void 0) {
      globalThis.clearTimeout(this.forceDestroyTimer);
      this.forceDestroyTimer = void 0;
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
const INPUT_STATE_IDLE = 0;
const INPUT_STATE_READY = 1;
const INPUT_STATE_EOF = 2;
function parseStdinLines(stdin) {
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
function createSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
async function ensureServiceWorkerController(swUrl) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !globalThis.isSecureContext) {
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
class WorkerTransport {
  constructor(config = {}) {
    __publicField(this, "createWorker");
    __publicField(this, "enableServiceWorkerStdin");
    __publicField(this, "serviceWorkerUrl");
    __publicField(this, "warmupPython");
    __publicField(this, "encoder", new TextEncoder());
    __publicField(this, "activeWorker", null);
    __publicField(this, "standbyWorker", null);
    __publicField(this, "standbyLanguage", null);
    __publicField(this, "standbyTimer");
    __publicField(this, "onEvent", null);
    __publicField(this, "stopTimer");
    __publicField(this, "activeLanguage", "python");
    __publicField(this, "stdinMode", "batch");
    __publicField(this, "maxInputBytes", 16384);
    __publicField(this, "stopGraceMs", 500);
    __publicField(this, "stoppingCode", null);
    __publicField(this, "runToken", 0);
    __publicField(this, "inputControl", null);
    __publicField(this, "inputData", null);
    __publicField(this, "interruptBuffer", null);
    __publicField(this, "swSessionId", null);
    __publicField(this, "swController", null);
    __publicField(this, "awaitingSwSeq", null);
    __publicField(this, "disposed", false);
    if (config.createWorker) {
      this.createWorker = config.createWorker;
    } else if (config.workerUrl) {
      const workerUrl = config.workerUrl;
      this.createWorker = () => new Worker(workerUrl, { type: "classic" });
    } else {
      this.createWorker = () => {
        throw new Error(
          "WorkerTransport requires either createWorker or workerUrl when running outside sandbox mode"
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
  get isRunning() {
    return this.activeWorker !== null;
  }
  warmup(language = "python") {
    if (this.disposed) return;
    if (this.standbyWorker && this.standbyLanguage === language) return;
    this.disposeStandbyWorker();
    const worker = this.createWorker();
    this.standbyWorker = worker;
    this.standbyLanguage = language;
    worker.onmessage = (event) => {
      if (worker !== this.standbyWorker) return;
      const parsed = parseWorkerEvent(event.data);
      if ((parsed == null ? void 0 : parsed.type) === "warmed") ;
    };
    worker.onerror = () => {
      if (worker !== this.standbyWorker) return;
      this.disposeStandbyWorker();
    };
    worker.postMessage({
      type: "warmup",
      language
    });
  }
  start(params, onEvent) {
    if (this.disposed || this.activeWorker) return;
    this.onEvent = onEvent;
    this.activeLanguage = params.language;
    this.maxInputBytes = params.maxInputBytes;
    this.stopGraceMs = params.stopGraceMs;
    this.stoppingCode = null;
    this.awaitingSwSeq = null;
    this.runToken += 1;
    const currentRunToken = this.runToken;
    const hasPreloadedStdin = params.stdin !== void 0;
    const hasSab = globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";
    if (hasPreloadedStdin) {
      this.launchWorker(params, "batch", parseStdinLines(params.stdin), hasSab);
      return;
    }
    if (hasSab) {
      this.launchWorker(params, "sab", void 0, true);
      return;
    }
    if (this.enableServiceWorkerStdin) {
      void this.startWithServiceWorkerFallback(params, currentRunToken);
      return;
    }
    this.launchWorker(params, "batch", [], false);
  }
  sendInput(line) {
    var _a, _b;
    if (this.disposed || !this.activeWorker) return false;
    const encoded = this.encoder.encode(line);
    if (encoded.byteLength > this.maxInputBytes) {
      (_a = this.onEvent) == null ? void 0 : _a.call(this, { type: "status", status: "Рядок вводу задовгий" });
      return false;
    }
    if (this.stdinMode === "sab") {
      if (!this.inputControl || !this.inputData) return false;
      if (Atomics.load(this.inputControl, 0) !== INPUT_STATE_IDLE) {
        (_b = this.onEvent) == null ? void 0 : _b.call(this, { type: "status", status: "Дочекайтеся, поки програма прочитає попередній рядок" });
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
        line
      });
      this.awaitingSwSeq = null;
      return true;
    }
    return false;
  }
  sendEof() {
    var _a, _b;
    if (this.disposed || !this.activeWorker) return false;
    if (this.stdinMode === "sab") {
      if (!this.inputControl || Atomics.load(this.inputControl, 0) !== INPUT_STATE_IDLE) {
        return false;
      }
      Atomics.store(this.inputControl, 0, INPUT_STATE_EOF);
      Atomics.notify(this.inputControl, 0);
      (_a = this.onEvent) == null ? void 0 : _a.call(this, { type: "status", status: "Кінець вводу" });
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
        eof: true
      });
      this.awaitingSwSeq = null;
      (_b = this.onEvent) == null ? void 0 : _b.call(this, { type: "status", status: "Кінець вводу" });
      return true;
    }
    return false;
  }
  stop(code) {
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
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.runToken += 1;
    this.clearStandbyTimer();
    this.disposeStandbyWorker();
    this.cleanupWorker();
    this.onEvent = null;
  }
  scheduleStandbyWarmup(language) {
    if (this.disposed || this.standbyTimer !== void 0) return;
    this.standbyTimer = globalThis.setTimeout(() => {
      this.standbyTimer = void 0;
      this.warmup(language);
    }, 0);
  }
  clearStandbyTimer() {
    if (this.standbyTimer !== void 0) {
      globalThis.clearTimeout(this.standbyTimer);
      this.standbyTimer = void 0;
    }
  }
  disposeStandbyWorker() {
    if (this.standbyWorker) {
      this.standbyWorker.onmessage = null;
      this.standbyWorker.onerror = null;
      this.standbyWorker.terminate();
      this.standbyWorker = null;
    }
    this.standbyLanguage = null;
  }
  acquireWorker(language) {
    if (this.standbyWorker && this.standbyLanguage === language) {
      const worker = this.standbyWorker;
      this.standbyWorker = null;
      this.standbyLanguage = null;
      return worker;
    }
    return this.createWorker();
  }
  async startWithServiceWorkerFallback(params, token) {
    const controller = await ensureServiceWorkerController(this.serviceWorkerUrl);
    if (this.disposed || token !== this.runToken) return;
    if (controller) {
      this.swController = controller;
      this.swSessionId = createSessionId();
      this.launchWorker(params, "sw-xhr", void 0, false);
      return;
    }
    this.launchWorker(params, "batch", [], false);
  }
  launchWorker(params, stdinMode, stdinLines, allocateSab) {
    if (this.disposed) return;
    this.stdinMode = stdinMode;
    let sharedInputControl;
    let sharedInputData;
    let sharedInterruptBuffer;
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
    worker.onmessage = (event) => {
      if (worker !== this.activeWorker) return;
      const parsed = parseWorkerEvent(event.data);
      if (!parsed) return;
      this.handleWorkerEvent(parsed);
    };
    worker.onerror = (event) => {
      var _a;
      if (worker !== this.activeWorker) return;
      (_a = this.onEvent) == null ? void 0 : _a.call(this, { type: "error", message: `Помилка worker: ${event.message}` });
      this.finish(RUNNER_EXIT_CODES.WORKER_ERROR);
    };
    worker.postMessage({
      type: "run",
      language: this.activeLanguage,
      code: params.code,
      stdinMode,
      stdinLines,
      swSessionId: this.swSessionId ?? void 0,
      inputControl: sharedInputControl,
      inputData: sharedInputData,
      interruptBuffer: sharedInterruptBuffer
    });
  }
  handleWorkerEvent(event) {
    var _a, _b, _c, _d, _e, _f;
    switch (event.type) {
      case "warmed":
        break;
      case "ready":
        (_a = this.onEvent) == null ? void 0 : _a.call(this, { type: "ready" });
        break;
      case "stdout":
        (_b = this.onEvent) == null ? void 0 : _b.call(this, { type: "stdout", text: event.text });
        break;
      case "stderr":
        (_c = this.onEvent) == null ? void 0 : _c.call(this, { type: "stderr", text: event.text });
        break;
      case "input-needed":
        if (this.stdinMode === "sw-xhr") {
          this.awaitingSwSeq = event.seq ?? null;
        }
        (_d = this.onEvent) == null ? void 0 : _d.call(this, { type: "input-needed" });
        break;
      case "input-consumed":
        (_e = this.onEvent) == null ? void 0 : _e.call(this, { type: "input-consumed" });
        break;
      case "output-limit":
        this.finish(RUNNER_EXIT_CODES.OUTPUT_LIMIT);
        break;
      case "error":
        (_f = this.onEvent) == null ? void 0 : _f.call(this, { type: "error", message: event.text });
        break;
      case "done":
        this.finish(this.stoppingCode ?? event.code);
        break;
    }
  }
  finish(code) {
    const callback = this.onEvent;
    this.cleanupWorker();
    callback == null ? void 0 : callback({ type: "done", code });
  }
  cleanupWorker() {
    var _a;
    if (this.stopTimer !== void 0) {
      globalThis.clearTimeout(this.stopTimer);
      this.stopTimer = void 0;
    }
    if (this.stdinMode === "sw-xhr" && this.swSessionId && this.swController) {
      this.swController.postMessage({ type: "sw-stdin-cancel", session: this.swSessionId });
    }
    const usedLanguage = this.activeLanguage;
    (_a = this.activeWorker) == null ? void 0 : _a.terminate();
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
const EXIT_STATUS_LABELS = {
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
  [RUNNER_EXIT_CODES.SANDBOX_ERROR]: "Помилка пісочниці"
};
class RunnerEngine {
  constructor(config = {}) {
    __publicField(this, "maxCodeBytes");
    __publicField(this, "maxInputBytes");
    __publicField(this, "maxOutputChars");
    __publicField(this, "executionTimeoutMs");
    __publicField(this, "startupTimeoutMs");
    __publicField(this, "stopGraceMs");
    __publicField(this, "transport");
    __publicField(this, "encoder", new TextEncoder());
    __publicField(this, "listeners", /* @__PURE__ */ new Map());
    __publicField(this, "executionTimer");
    __publicField(this, "startupTimer");
    __publicField(this, "phase", "idle");
    __publicField(this, "outputLength", 0);
    __publicField(this, "outputLimitTriggered", false);
    __publicField(this, "stoppingCode", null);
    __publicField(this, "disposed", false);
    this.maxCodeBytes = config.maxCodeBytes ?? DEFAULT_MAX_CODE_BYTES;
    this.maxInputBytes = config.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
    this.maxOutputChars = config.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
    this.executionTimeoutMs = config.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS;
    this.startupTimeoutMs = config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.stopGraceMs = config.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.transport = config.sandbox ? new IframeSandboxTransport(config.sandbox) : new WorkerTransport({
      createWorker: config.createWorker,
      workerUrl: config.workerUrl,
      enableServiceWorkerStdin: config.enableServiceWorkerStdin,
      serviceWorkerUrl: config.serviceWorkerUrl,
      warmupPython: config.warmupPython
    });
  }
  get isRunning() {
    return this.phase !== "idle" || this.transport.isRunning;
  }
  get isDisposed() {
    return this.disposed;
  }
  on(event, listener) {
    if (this.disposed) {
      throw new Error("RunnerEngine has been disposed");
    }
    let set = this.listeners.get(event);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      this.off(event, listener);
    };
  }
  off(event, listener) {
    var _a;
    (_a = this.listeners.get(event)) == null ? void 0 : _a.delete(listener);
  }
  run(options) {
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
        message: `Помилка: розмір коду (${codeBytes} байт) перевищує ліміт (${this.maxCodeBytes} байт).`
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
      this.startupTimeoutMs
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
        stopGraceMs: this.stopGraceMs
      },
      (event) => this.handleTransportEvent(event)
    );
    return true;
  }
  sendInput(line) {
    if (this.disposed || this.phase !== "running") {
      return false;
    }
    return this.transport.sendInput(line);
  }
  sendEof() {
    if (this.disposed || this.phase !== "running") {
      return false;
    }
    return this.transport.sendEof();
  }
  stop(code = RUNNER_EXIT_CODES.USER_STOPPED) {
    if (!this.isRunning || this.phase === "stopping") return;
    this.phase = "stopping";
    this.stoppingCode = code;
    this.emitStatus("Зупиняю…");
    this.transport.stop(code);
  }
  dispose() {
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
  handleTransportEvent(event) {
    switch (event.type) {
      case "ready":
        if (this.phase !== "starting") return;
        this.phase = "running";
        if (this.startupTimer !== void 0) {
          globalThis.clearTimeout(this.startupTimer);
          this.startupTimer = void 0;
        }
        this.emitStatus("Виконується");
        this.emit("ready", void 0);
        this.executionTimer = globalThis.setTimeout(
          () => this.stop(RUNNER_EXIT_CODES.TIME_LIMIT),
          this.executionTimeoutMs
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
        this.emit("input-needed", void 0);
        break;
      case "input-consumed":
        if (this.phase !== "running") return;
        this.emit("input-consumed", void 0);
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
  handleOutput(channel, text) {
    const remaining = this.maxOutputChars - this.outputLength;
    if (remaining <= 0) return;
    const visibleText = text.slice(0, remaining);
    this.outputLength += visibleText.length;
    this.emit(channel, { text: visibleText });
    if (visibleText.length < text.length) {
      this.triggerOutputLimit();
    }
  }
  triggerOutputLimit() {
    if (this.outputLimitTriggered) return;
    this.outputLimitTriggered = true;
    this.outputLength = this.maxOutputChars;
    this.emit("stdout", { text: "\n[Вивід обрізано: перевищено ліміт прототипу]\n" });
    this.stop(RUNNER_EXIT_CODES.OUTPUT_LIMIT);
  }
  finishExecution(code) {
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
  clearTimers() {
    if (this.executionTimer !== void 0) {
      globalThis.clearTimeout(this.executionTimer);
      this.executionTimer = void 0;
    }
    if (this.startupTimer !== void 0) {
      globalThis.clearTimeout(this.startupTimer);
      this.startupTimer = void 0;
    }
  }
  emitStatus(status, code) {
    this.emit("status", { status, code });
  }
  emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      listener(payload);
    }
  }
}
export {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  DEFAULT_MAX_CODE_BYTES,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_STOP_GRACE_MS,
  IframeSandboxTransport,
  RUNNER_EXIT_CODES,
  RunnerEngine,
  WORKER_DONE_CODES,
  WorkerTransport
};
//# sourceMappingURL=index.js.map
