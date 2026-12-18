import type {
  RunWorkerMessage,
  RunnerWorkerEvent,
  WorkerDoneCode,
  WorkerInboundMessage,
} from "./core/types";
import { WORKER_DONE_CODES } from "./core/types";
import { createLanguageAdapter } from "./worker/adapters";
import { createWorkerIoContext } from "./worker/io";
import { lockdownWorkerGlobals } from "./worker/lockdown";
import type { CompileDiagnostic, CompileResult, LanguageAdapter } from "./worker/types";

// Capture the native postMessage channel in a private closure before any user code runs.
const rawPostMessage = self.postMessage.bind(self);

function safePost(event: RunnerWorkerEvent): void {
  rawPostMessage(event);
}

function postDone(code: WorkerDoneCode): void {
  safePost({ type: "done", code });
}

function formatDiagnostics(diagnostics: readonly CompileDiagnostic[]): string {
  return diagnostics
    .map((diag) => {
      const location =
        diag.line !== undefined
          ? `:${diag.line}${diag.column !== undefined ? `:${diag.column}` : ""}`
          : "";
      return `[${diag.severity}${location}] ${diag.message}`;
    })
    .join("\n");
}

async function runWithOptionalTimeout<T>(
  work: () => Promise<T> | T,
  timeoutMs: number | undefined,
  timeoutMessage: string,
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) {
    return await work();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = globalThis.setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
  }
}

let executionStarted = false;
let warmedAdapter: LanguageAdapter | null = null;
let warmupPromise: Promise<void> | null = null;

async function handleWarmup(language: string): Promise<void> {
  try {
    const adapter = createLanguageAdapter(language);
    await adapter.warmup?.();
    warmedAdapter = adapter;
    safePost({ type: "warmed" });
  } catch {
    // Warmup failure is non-fatal; a cold prepare() will surface any real error on run.
    warmedAdapter = null;
  }
}

async function execute(message: RunWorkerMessage): Promise<void> {
  if (warmupPromise) {
    await warmupPromise;
    warmupPromise = null;
  }

  const io = createWorkerIoContext(message, safePost);
  let adapter: LanguageAdapter | null = null;

  try {
    if (warmedAdapter && warmedAdapter.id === message.language) {
      adapter = warmedAdapter;
      warmedAdapter = null;
    } else {
      await warmedAdapter?.dispose?.();
      warmedAdapter = null;
      adapter = createLanguageAdapter(message.language);
    }

    await adapter.prepare(io);

    // Lock down messaging, network, and storage APIs after runtime bootstrap
    // and strictly before any user code is compiled or executed.
    lockdownWorkerGlobals();
    safePost({ type: "ready" });

    let compiledArtifact = undefined;
    if (adapter.compile) {
      let compileResult: CompileResult;
      try {
        compileResult = await runWithOptionalTimeout(
          () => adapter!.compile!(message.code, io),
          adapter.compilationLimits?.timeoutMs,
          `Compilation exceeded limit (${adapter.compilationLimits?.timeoutMs} ms)`,
        );
      } catch (compileError) {
        const msg =
          compileError instanceof Error ? compileError.message : String(compileError);
        safePost({ type: "error", text: msg });
        postDone(WORKER_DONE_CODES.COMPILE_ERROR);
        return;
      }

      if (!compileResult.ok) {
        const messageText =
          formatDiagnostics(compileResult.diagnostics) || "Compilation failed";
        safePost({ type: "error", text: messageText });
        postDone(WORKER_DONE_CODES.COMPILE_ERROR);
        return;
      }

      if (
        compileResult.artifact.kind === "wasm" &&
        adapter.compilationLimits &&
        compileResult.artifact.moduleBytes.byteLength > adapter.compilationLimits.maxBinaryBytes
      ) {
        safePost({
          type: "error",
          text: `Compiled WASM binary (${compileResult.artifact.moduleBytes.byteLength} bytes) exceeds limit (${adapter.compilationLimits.maxBinaryBytes} bytes).`,
        });
        postDone(WORKER_DONE_CODES.COMPILE_ERROR);
        return;
      }

      compiledArtifact = compileResult.artifact;
    }

    await adapter.execute(message.code, io, compiledArtifact);
    io.flush();
    postDone(WORKER_DONE_CODES.COMPLETED);
  } catch (error) {
    lockdownWorkerGlobals();
    io.flush();
    const text = error instanceof Error ? error.stack ?? error.message : String(error);
    if (text.includes("KeyboardInterrupt") || text.includes("Execution interrupted")) {
      postDone(WORKER_DONE_CODES.INTERRUPTED);
      return;
    }
    safePost({ type: "error", text });
    postDone(WORKER_DONE_CODES.RUNTIME_ERROR);
  } finally {
    io.flush();
    await adapter?.dispose?.();
  }
}

self.addEventListener("message", (event: MessageEvent<WorkerInboundMessage>) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "warmup") {
    if (executionStarted || warmupPromise || warmedAdapter) return;
    warmupPromise = handleWarmup(data.language);
    return;
  }

  if (data.type === "run") {
    if (executionStarted) return;
    executionStarted = true;
    void execute(data);
  }
});
