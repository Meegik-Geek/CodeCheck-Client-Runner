import { parseHostToSandboxMessage } from "./core/protocol";
import {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_STOP_GRACE_MS,
} from "./core/constants";
import { WorkerTransport } from "./core/transports/worker-transport";
import type { HostToSandboxMessage, SandboxToHostMessage } from "./core/types";

function resolveAllowedParentOrigin(): string | null {
  const hash = globalThis.location.hash;
  if (!hash.startsWith("#")) return null;
  const raw = new URLSearchParams(hash.slice(1)).get("parentOrigin");
  if (!raw || raw === "null") return null;

  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

const allowedParentOrigin = resolveAllowedParentOrigin();
const transport = new WorkerTransport({
  enableServiceWorkerStdin: true,
  warmupPython: true,
  createWorker: () => new Worker(new URL("./runner.worker.ts", import.meta.url), { type: "classic" }),
});
let port: MessagePort | null = null;

function postToHost(message: SandboxToHostMessage): void {
  port?.postMessage(message);
}

function handleHostMessage(message: HostToSandboxMessage): void {
  switch (message.type) {
    case "run":
      transport.start(
        {
          language: message.language,
          code: message.code,
          stdin: message.stdin,
          maxInputBytes: DEFAULT_MAX_INPUT_BYTES,
          maxOutputChars: DEFAULT_MAX_OUTPUT_CHARS,
          executionTimeoutMs: DEFAULT_EXECUTION_TIMEOUT_MS,
          startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
          stopGraceMs: DEFAULT_STOP_GRACE_MS,
        },
        (event) => {
          postToHost(event);
        },
      );
      break;
    case "stdin-line":
      transport.sendInput(message.line);
      break;
    case "stdin-eof":
      transport.sendEof();
      break;
    case "stop":
      transport.stop(message.code);
      break;
  }
}

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (port !== null) return;
  if (event.source !== globalThis.parent) return;
  if (allowedParentOrigin && event.origin !== allowedParentOrigin) return;

  const data = event.data as { type?: unknown } | null;
  if (!data || typeof data !== "object" || data.type !== "sandbox-init") return;

  const incomingPort = event.ports[0];
  if (!(incomingPort instanceof MessagePort)) return;

  port = incomingPort;
  port.onmessage = (portEvent: MessageEvent<unknown>) => {
    const parsed = parseHostToSandboxMessage(portEvent.data);
    if (!parsed) return;
    handleHostMessage(parsed);
  };
});

globalThis.addEventListener("beforeunload", () => {
  transport.dispose();
  port?.close();
  port = null;
});

globalThis.parent.postMessage(
  { type: "sandbox-ready" } satisfies SandboxToHostMessage,
  allowedParentOrigin ?? "*",
);
