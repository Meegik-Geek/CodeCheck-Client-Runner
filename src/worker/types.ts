export interface WorkerIoContext {
  readonly interruptBuffer: Int32Array | null;
  emitStdout(text: string): void;
  emitStderr(text: string): void;
  readInputLine(): string | null;
  flush(): void;
}

export type LanguageExecutionMode = "interpreted" | "two-phase-wasm";

export interface VirtualFileEntry {
  readonly path: string;
  readonly content: Uint8Array | string;
  readonly readonly?: boolean;
}

export interface VirtualFsLimits {
  readonly maxFiles: number;
  readonly maxTotalBytes: number;
}

export interface CompilationLimits {
  readonly timeoutMs: number;
  readonly maxBinaryBytes: number;
}

export interface ExecutionLimits {
  readonly timeoutMs: number;
  readonly maxMemoryBytes: number;
  readonly virtualFs: VirtualFsLimits;
}

export interface CompileDiagnostic {
  readonly severity: "error" | "warning" | "note";
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

export interface CompiledWasmArtifact {
  readonly kind: "wasm";
  readonly moduleBytes: Uint8Array;
  readonly entryPoint?: string;
  readonly initialFiles?: readonly VirtualFileEntry[];
}

export interface CompiledScriptArtifact {
  readonly kind: "script";
  readonly source: string;
  readonly initialFiles?: readonly VirtualFileEntry[];
}

export type CompiledProgramArtifact = CompiledWasmArtifact | CompiledScriptArtifact;

export type CompileResult<TArtifact extends CompiledProgramArtifact = CompiledProgramArtifact> =
  | {
      readonly ok: true;
      readonly artifact: TArtifact;
      readonly diagnostics?: readonly CompileDiagnostic[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly CompileDiagnostic[];
    };

/**
 * Contract for language runtimes inside the runner worker.
 *
 * Future compiled languages (such as C++ via Clang/LLVM-WASM -> WASI) and scripted
 * WASM runtimes (such as PHP via php-wasm) implement `executionMode: "two-phase-wasm"`
 * with `compile()` producing an isolated `CompiledProgramArtifact` (and optional in-memory
 * `initialFiles`) before `execute()` instantiates a fresh memory/FS sandbox per run.
 */
export interface LanguageAdapter<
  TArtifact extends CompiledProgramArtifact = CompiledProgramArtifact,
> {
  readonly id: string;
  readonly executionMode: LanguageExecutionMode;
  readonly compilationLimits?: CompilationLimits;
  readonly executionLimits?: ExecutionLimits;
  warmup?(): Promise<void> | void;
  prepare(context: WorkerIoContext): Promise<void> | void;
  compile?(code: string, context: WorkerIoContext): Promise<CompileResult<TArtifact>> | CompileResult<TArtifact>;
  execute(code: string, context: WorkerIoContext, compiled?: TArtifact): Promise<void> | void;
  interrupt?(): void;
  dispose?(): Promise<void> | void;
}
