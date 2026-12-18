export type RunnerLanguage = "python" | "javascript" | (string & {});

export type StdinMode = "sab" | "batch" | "sw-xhr";

export const RUNNER_EXIT_CODES = {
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
  SANDBOX_ERROR: "sandbox-error",
} as const;

export type RunnerExitCode = (typeof RUNNER_EXIT_CODES)[keyof typeof RUNNER_EXIT_CODES];

export const WORKER_DONE_CODES = {
  COMPLETED: RUNNER_EXIT_CODES.COMPLETED,
  INTERRUPTED: RUNNER_EXIT_CODES.INTERRUPTED,
  COMPILE_ERROR: RUNNER_EXIT_CODES.COMPILE_ERROR,
  RUNTIME_ERROR: RUNNER_EXIT_CODES.RUNTIME_ERROR,
} as const;

export type WorkerDoneCode = (typeof WORKER_DONE_CODES)[keyof typeof WORKER_DONE_CODES];

export interface RunOptions {
  language: RunnerLanguage;
  code: string;
  stdin?: string | readonly string[];
}

export interface SandboxConfig {
  /** URL to the sandbox HTML entrypoint (recommended: a dedicated separate origin). */
  url: string;
  /**
   * Expected origin of messages coming from the sandbox iframe.
   * Defaults to `"null"` when `allowSameOriginOnCrossOrigin` is false (opaque sandbox origin).
   */
  expectedOrigin?: string;
  /**
   * Opt-in only when `url` is hosted on a strictly different origin from the host page
   * and Service Worker / cross-origin-isolated features are required inside the iframe.
   * Refused at runtime if `url` resolves to the same origin as the host page.
   */
  allowSameOriginOnCrossOrigin?: boolean;
  /** Optional parent origin restriction passed to the sandbox page. */
  allowedParentOrigin?: string;
  /** Maximum time to wait for iframe sandbox bootstrap (ms). */
  readyTimeoutMs?: number;
  /** Optional container element to mount the hidden iframe into (defaults to document.body). */
  container?: HTMLElement;
}

export interface RunnerConfig {
  maxCodeBytes?: number;
  maxInputBytes?: number;
  maxOutputChars?: number;
  executionTimeoutMs?: number;
  startupTimeoutMs?: number;
  stopGraceMs?: number;
  createWorker?: () => Worker;
  /** Classic worker script URL used by WorkerTransport when createWorker is not provided. */
  workerUrl?: string | URL;
  sandbox?: SandboxConfig;
  /** Enables Service Worker + synchronous XHR stdin bridge when SharedArrayBuffer is unavailable. */
  enableServiceWorkerStdin?: boolean;
  serviceWorkerUrl?: string;
  /** Pre-warms a clean standby Pyodide worker in the background and replenishes it after runs. */
  warmupPython?: boolean;
}

export interface RunnerEventMap {
  ready: undefined;
  stdout: { text: string };
  stderr: { text: string };
  "input-needed": undefined;
  "input-consumed": undefined;
  status: { status: string; code?: RunnerExitCode };
  error: { message: string };
  done: { code: RunnerExitCode; status: string };
}

export type RunnerEventType = keyof RunnerEventMap;
export type RunnerEventListener<K extends RunnerEventType> = (payload: RunnerEventMap[K]) => void;

export interface WarmupWorkerMessage {
  type: "warmup";
  language: string;
}

export interface RunWorkerMessage {
  type: "run";
  language: string;
  code: string;
  stdinMode: StdinMode;
  stdinLines?: string[];
  swSessionId?: string;
  inputControl?: SharedArrayBuffer;
  inputData?: SharedArrayBuffer;
  interruptBuffer?: SharedArrayBuffer;
}

export type WorkerInboundMessage = WarmupWorkerMessage | RunWorkerMessage;

export type RunnerWorkerEvent =
  | { type: "warmed" }
  | { type: "ready" }
  | { type: "stdout"; text: string }
  | { type: "stderr"; text: string }
  | { type: "input-needed"; seq?: number }
  | { type: "input-consumed" }
  | { type: "output-limit" }
  | { type: "error"; text: string }
  | { type: "done"; code: WorkerDoneCode };

export type HostToSandboxMessage =
  | { type: "run"; language: string; code: string; stdin?: string | readonly string[] }
  | { type: "stdin-line"; line: string }
  | { type: "stdin-eof" }
  | { type: "stop"; code: RunnerExitCode };

export type SandboxToHostMessage =
  | { type: "sandbox-ready" }
  | { type: "ready" }
  | { type: "stdout"; text: string }
  | { type: "stderr"; text: string }
  | { type: "input-needed" }
  | { type: "input-consumed" }
  | { type: "status"; status: string; code?: RunnerExitCode }
  | { type: "error"; message: string }
  | { type: "done"; code: RunnerExitCode };
