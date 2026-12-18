import type { LanguageAdapter, WorkerIoContext } from "../types";

declare function importScripts(...urls: string[]): void;

interface PyodideRuntime {
  setStdin(options: { stdin: () => string | null; isatty: boolean }): void;
  setStdout(options: { write: (buffer: Uint8Array) => number; isatty: boolean }): void;
  setStderr(options: { write: (buffer: Uint8Array) => number; isatty: boolean }): void;
  setInterruptBuffer(buffer: Int32Array): void;
  runPython(code: string): unknown;
  globals: {
    set(name: string, value: unknown): void;
    delete(name: string): void;
  };
}

declare const loadPyodide: (options: { indexURL: string }) => Promise<PyodideRuntime>;

const PYODIDE_SOURCE_VAR = "__client_runner_source";

export class PythonPyodideAdapter implements LanguageAdapter {
  readonly id = "python";
  readonly executionMode = "interpreted" as const;

  private pyodide: PyodideRuntime | null = null;
  private interruptBuffer: Int32Array | null = null;
  private stdoutDecoder: TextDecoder | null = null;
  private stderrDecoder: TextDecoder | null = null;

  async warmup(): Promise<void> {
    if (this.pyodide) return;
    importScripts("/pyodide/pyodide.js");
    this.pyodide = await loadPyodide({ indexURL: `${self.location.origin}/pyodide/` });
  }

  async prepare(context: WorkerIoContext): Promise<void> {
    if (!this.pyodide) {
      await this.warmup();
    }

    const pyodide = this.pyodide;
    if (!pyodide) {
      throw new Error("Failed to initialize Pyodide runtime");
    }

    this.interruptBuffer = context.interruptBuffer;
    this.stdoutDecoder = new TextDecoder();
    this.stderrDecoder = new TextDecoder();

    if (context.interruptBuffer) {
      pyodide.setInterruptBuffer(context.interruptBuffer);
    }
    pyodide.setStdin({ stdin: context.readInputLine, isatty: true });
    pyodide.setStdout({
      isatty: true,
      write: (buffer) => {
        context.emitStdout(this.stdoutDecoder!.decode(buffer, { stream: true }));
        return buffer.byteLength;
      },
    });
    pyodide.setStderr({
      isatty: true,
      write: (buffer) => {
        context.emitStderr(this.stderrDecoder!.decode(buffer, { stream: true }));
        return buffer.byteLength;
      },
    });
  }

  execute(code: string, context: WorkerIoContext): void {
    if (!this.pyodide) {
      throw new Error("Python runtime is not prepared");
    }

    this.pyodide.globals.set(PYODIDE_SOURCE_VAR, code);
    try {
      this.pyodide.runPython(`exec(compile(${PYODIDE_SOURCE_VAR}, 'main.py', 'exec'), {})`);
    } finally {
      this.pyodide.globals.delete(PYODIDE_SOURCE_VAR);
    }

    if (this.stdoutDecoder) {
      context.emitStdout(this.stdoutDecoder.decode());
    }
    if (this.stderrDecoder) {
      context.emitStderr(this.stderrDecoder.decode());
    }
  }

  interrupt(): void {
    if (this.interruptBuffer) {
      Atomics.store(this.interruptBuffer, 0, 2);
    }
  }

  dispose(): void {
    this.pyodide = null;
    this.interruptBuffer = null;
    this.stdoutDecoder = null;
    this.stderrDecoder = null;
  }
}
