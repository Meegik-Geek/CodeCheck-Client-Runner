import type {
  HostToSandboxMessage,
  RunnerExitCode,
  RunnerWorkerEvent,
  SandboxToHostMessage,
  WorkerDoneCode,
} from "./types";
import { RUNNER_EXIT_CODES, WORKER_DONE_CODES } from "./types";

const VALID_WORKER_DONE_CODES = new Set<string>(Object.values(WORKER_DONE_CODES));
const VALID_RUNNER_EXIT_CODES = new Set<string>(Object.values(RUNNER_EXIT_CODES));

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWorkerDoneCode(value: unknown): value is WorkerDoneCode {
  return typeof value === "string" && VALID_WORKER_DONE_CODES.has(value);
}

export function isRunnerExitCode(value: unknown): value is RunnerExitCode {
  return typeof value === "string" && VALID_RUNNER_EXIT_CODES.has(value);
}

export function parseWorkerEvent(raw: unknown): RunnerWorkerEvent | null {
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
      if (raw.seq !== undefined && (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 0)) {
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

export function parseHostToSandboxMessage(raw: unknown): HostToSandboxMessage | null {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") {
    return null;
  }

  switch (raw.type) {
    case "run": {
      if (typeof raw.language !== "string" || typeof raw.code !== "string") return null;
      if (raw.stdin !== undefined) {
        const isString = typeof raw.stdin === "string";
        const isStringArray =
          Array.isArray(raw.stdin) && raw.stdin.every((item) => typeof item === "string");
        if (!isString && !isStringArray) return null;
      }
      return {
        type: "run",
        language: raw.language,
        code: raw.code,
        stdin: raw.stdin as string | readonly string[] | undefined,
      };
    }
    case "stdin-line":
      if (typeof raw.line !== "string") return null;
      return { type: "stdin-line", line: raw.line };
    case "stdin-eof":
      return { type: "stdin-eof" };
    case "stop":
      if (!isRunnerExitCode(raw.code)) return null;
      return { type: "stop", code: raw.code };
    default:
      return null;
  }
}

export function parseSandboxToHostMessage(raw: unknown): SandboxToHostMessage | null {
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
      if (raw.code !== undefined && !isRunnerExitCode(raw.code)) return null;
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
