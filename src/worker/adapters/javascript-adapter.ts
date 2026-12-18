import { QuickJSFFI } from "@jitl/quickjs-wasmfile-release-sync/ffi";
import QuickJSRaw from "@jitl/quickjs-wasmfile-release-sync/emscripten-module";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import type { LanguageAdapter, WorkerIoContext } from "../types";

const QUICKJS_MEMORY_LIMIT_BYTES = 32 * 1024 * 1024;
const QUICKJS_WASM_INITIAL_PAGES = 256; // 16 MiB
const QUICKJS_WASM_MAX_PAGES = 768; // 48 MiB hard WebAssembly.Memory ceiling
const QUICKJS_MAX_STACK_BYTES = 512 * 1024;
const QUICKJS_EXECUTION_DEADLINE_MS = 10_500;

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function toJsError(dumped: unknown): Error {
  if (typeof dumped === "object" && dumped !== null) {
    const record = dumped as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : "Error";
    const message = typeof record.message === "string" ? record.message : String(dumped);
    if (name === "InternalError" && message === "interrupted") {
      return new Error("Execution interrupted");
    }
    const stack = typeof record.stack === "string" ? record.stack : "";
    const header = `${name}: ${message}`;
    return new Error(stack ? `${header}\n${stack}` : header);
  }
  return new Error(String(dumped));
}

export class JavaScriptAdapter implements LanguageAdapter {
  readonly id = "javascript";
  readonly executionMode = "interpreted" as const;
  readonly executionLimits = {
    timeoutMs: QUICKJS_EXECUTION_DEADLINE_MS,
    maxMemoryBytes: QUICKJS_MEMORY_LIMIT_BYTES,
    virtualFs: { maxFiles: 0, maxTotalBytes: 0 },
  };

  private module: QuickJSWASMModule | null = null;
  private runtime: QuickJSRuntime | null = null;
  private vm: QuickJSContext | null = null;
  private interruptRequested = false;

  async prepare(context: WorkerIoContext): Promise<void> {
    const baseVariant = {
      type: "sync" as const,
      importFFI: async () => QuickJSFFI,
      importModuleLoader: async () => QuickJSRaw,
    };
    const wasmMemory = new WebAssembly.Memory({
      initial: QUICKJS_WASM_INITIAL_PAGES,
      maximum: QUICKJS_WASM_MAX_PAGES,
    });
    const variant = newVariant(baseVariant, { wasmMemory });

    const module = await newQuickJSWASMModuleFromVariant(variant);
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(QUICKJS_MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(QUICKJS_MAX_STACK_BYTES);

    const vm = runtime.newContext();
    this.module = module;
    this.runtime = runtime;
    this.vm = vm;
    this.interruptRequested = false;
    void context;
  }

  execute(code: string, context: WorkerIoContext): void {
    const runtime = this.runtime;
    const vm = this.vm;
    if (!runtime || !vm) {
      throw new Error("JavaScript QuickJS runtime is not prepared");
    }

    let pausedWaitMs = 0;
    const startedAt = Date.now();
    runtime.setInterruptHandler(() => {
      if (this.interruptRequested) return true;
      if (context.interruptBuffer && Atomics.load(context.interruptBuffer, 0) === 2) {
        return true;
      }
      return Date.now() - startedAt - pausedWaitMs >= QUICKJS_EXECUTION_DEADLINE_MS;
    });

    this.installGlobals(vm, context, (waitMs) => {
      pausedWaitMs += waitMs;
    });

    const result = vm.evalCode(code, "main.js");
    if (result.error) {
      const dumped = vm.dump(result.error);
      result.error.dispose();
      throw toJsError(dumped);
    }
    result.value.dispose();

    while (runtime.hasPendingJob()) {
      const jobResult = runtime.executePendingJobs();
      if (jobResult.error) {
        const dumped = vm.dump(jobResult.error);
        jobResult.error.dispose();
        throw toJsError(dumped);
      }
    }
  }

  interrupt(): void {
    this.interruptRequested = true;
  }

  dispose(): void {
    this.vm?.dispose();
    this.vm = null;
    this.runtime?.dispose();
    this.runtime = null;
    this.module = null;
    this.interruptRequested = false;
  }

  private installGlobals(
    vm: QuickJSContext,
    context: WorkerIoContext,
    onWaitElapsed: (ms: number) => void,
  ): void {
    const consoleObj = vm.newObject();

    const makePrinter = (name: string, target: (text: string) => void) => {
      const fn = vm.newFunction(name, (...args) => {
        const formatted = args.map((handle) => formatValue(vm.dump(handle))).join(" ");
        target(`${formatted}\n`);
      });
      vm.setProp(consoleObj, name, fn);
      fn.dispose();
    };

    makePrinter("log", context.emitStdout);
    makePrinter("info", context.emitStdout);
    makePrinter("warn", context.emitStderr);
    makePrinter("error", context.emitStderr);

    vm.setProp(vm.global, "console", consoleObj);
    consoleObj.dispose();

    const inputFn = vm.newFunction("input", (promptHandle) => {
      const prompt = promptHandle ? String(vm.dump(promptHandle) ?? "") : "";
      if (prompt) context.emitStdout(prompt);
      const waitStart = Date.now();
      const line = context.readInputLine();
      onWaitElapsed(Date.now() - waitStart);
      if (line === null) {
        throw new Error("End of input");
      }
      return vm.newString(line);
    });

    vm.setProp(vm.global, "input", inputFn);
    inputFn.dispose();
  }
}
