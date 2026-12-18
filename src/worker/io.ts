import type { RunWorkerMessage, RunnerWorkerEvent } from "../core/types";
import type { WorkerIoContext } from "./types";

const OUTPUT_LIMIT = 100_000;
const INPUT_WAIT_MS = 100;
const BATCH_MAX_CHARS = 4_096;
const BATCH_FLUSH_MS = 20;

// Capture native XMLHttpRequest before lockdownWorkerGlobals() removes it from self.
const NativeXMLHttpRequest = typeof XMLHttpRequest === "function" ? XMLHttpRequest : null;

export type WorkerPost = (event: RunnerWorkerEvent) => void;

export function createWorkerIoContext(
  message: RunWorkerMessage,
  post: WorkerPost,
): WorkerIoContext {
  const interruptBuffer = message.interruptBuffer ? new Int32Array(message.interruptBuffer) : null;
  const control = message.inputControl ? new Int32Array(message.inputControl) : null;
  const data = message.inputData ? new Uint8Array(message.inputData) : null;
  const decoder = new TextDecoder();

  const batchLines = [...(message.stdinLines ?? [])];
  let batchCursor = 0;
  let swSeq = 0;

  let outputLength = 0;
  let outputLimitSent = false;

  let pendingChannel: "stdout" | "stderr" | null = null;
  let pendingChunks: string[] = [];
  let pendingChars = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let lastFlushAt = performance.now();

  function flush(): void {
    if (flushTimer !== undefined) {
      globalThis.clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (pendingChannel !== null && pendingChunks.length > 0) {
      post({ type: pendingChannel, text: pendingChunks.join("") });
      pendingChunks = [];
      pendingChars = 0;
      pendingChannel = null;
      lastFlushAt = performance.now();
    }
  }

  function emit(channel: "stdout" | "stderr", text: string): void {
    if (!text || outputLimitSent) return;

    if (pendingChannel !== null && pendingChannel !== channel) {
      flush();
    }

    const remaining = OUTPUT_LIMIT - outputLength;
    if (remaining <= 0) {
      flush();
      outputLimitSent = true;
      post({ type: "output-limit" });
      return;
    }

    const visibleChunk = text.length > remaining ? text.slice(0, remaining) : text;
    outputLength += visibleChunk.length;
    pendingChannel = channel;
    pendingChunks.push(visibleChunk);
    pendingChars += visibleChunk.length;

    if (text.length > remaining) {
      flush();
      outputLimitSent = true;
      post({ type: "output-limit" });
      return;
    }

    if (pendingChars >= BATCH_MAX_CHARS || performance.now() - lastFlushAt >= BATCH_FLUSH_MS) {
      flush();
    } else if (flushTimer === undefined) {
      flushTimer = globalThis.setTimeout(flush, BATCH_FLUSH_MS);
    }
  }

  function readSabInputLine(): string | null {
    if (!control || !data || !interruptBuffer) {
      throw new Error("SharedArrayBuffer stdin buffers are missing");
    }

    flush();
    post({ type: "input-needed" });

    while (true) {
      if (Atomics.load(interruptBuffer, 0) === 2) {
        throw new Error("Execution interrupted");
      }

      const state = Atomics.load(control, 0);
      if (state === 2) return null;
      if (state === 1) {
        const length = Atomics.load(control, 1);
        if (length < 0 || length > data.byteLength) {
          Atomics.store(control, 1, 0);
          Atomics.store(control, 0, 0);
          Atomics.notify(control, 0);
          throw new Error(`Invalid input length: ${length}`);
        }
        const line = decoder.decode(new Uint8Array(data.subarray(0, length)));
        Atomics.store(control, 1, 0);
        Atomics.store(control, 0, 0);
        Atomics.notify(control, 0);
        post({ type: "input-consumed" });
        return line;
      }

      Atomics.wait(control, 0, 0, INPUT_WAIT_MS);
    }
  }

  function readServiceWorkerInputLine(): string | null {
    if (!NativeXMLHttpRequest || !message.swSessionId) {
      throw new Error("Service Worker stdin bridge is unavailable");
    }

    swSeq += 1;
    flush();
    post({ type: "input-needed", seq: swSeq });

    const xhr = new NativeXMLHttpRequest();
    const url = `/__runner_stdin__?session=${encodeURIComponent(message.swSessionId)}&seq=${swSeq}`;
    xhr.open("GET", url, false);
    xhr.send();

    if (xhr.status !== 200) {
      throw new Error(`Interactive stdin failed with status ${xhr.status}`);
    }

    const payload = JSON.parse(xhr.responseText) as { eof?: boolean; line?: string };
    post({ type: "input-consumed" });
    return payload.eof ? null : String(payload.line ?? "");
  }

  function readInputLine(): string | null {
    switch (message.stdinMode) {
      case "sab":
        return readSabInputLine();
      case "sw-xhr":
        return readServiceWorkerInputLine();
      case "batch":
      default:
        return batchCursor < batchLines.length ? batchLines[batchCursor++] : null;
    }
  }

  return {
    interruptBuffer,
    emitStdout: (text: string) => emit("stdout", text),
    emitStderr: (text: string) => emit("stderr", text),
    readInputLine,
    flush,
  };
}
