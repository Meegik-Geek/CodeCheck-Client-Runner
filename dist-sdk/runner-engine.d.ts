import type { RunOptions, RunnerConfig, RunnerEventListener, RunnerEventType, RunnerExitCode } from "./types";
/**
 * Browser-side code execution orchestrator decoupled from UI/DOM.
 * Delegates execution to either a direct Web Worker or a sandboxed cross-origin iframe.
 */
export declare class RunnerEngine {
    private readonly maxCodeBytes;
    private readonly maxInputBytes;
    private readonly maxOutputChars;
    private readonly executionTimeoutMs;
    private readonly startupTimeoutMs;
    private readonly stopGraceMs;
    private readonly transport;
    private readonly encoder;
    private readonly listeners;
    private executionTimer;
    private startupTimer;
    private phase;
    private outputLength;
    private outputLimitTriggered;
    private stoppingCode;
    private disposed;
    constructor(config?: RunnerConfig);
    get isRunning(): boolean;
    get isDisposed(): boolean;
    on<K extends RunnerEventType>(event: K, listener: RunnerEventListener<K>): () => void;
    off<K extends RunnerEventType>(event: K, listener: RunnerEventListener<K>): void;
    run(options: RunOptions): boolean;
    sendInput(line: string): boolean;
    sendEof(): boolean;
    stop(code?: RunnerExitCode): void;
    dispose(): void;
    private handleTransportEvent;
    private handleOutput;
    private triggerOutputLimit;
    private finishExecution;
    private clearTimers;
    private emitStatus;
    private emit;
}
//# sourceMappingURL=runner-engine.d.ts.map