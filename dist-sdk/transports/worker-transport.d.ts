import type { RunnerExitCode } from "../types";
import type { RunnerTransport, TransportEvent, TransportRunParams } from "./types";
export interface WorkerTransportConfig {
    createWorker?: () => Worker;
    workerUrl?: string | URL;
    enableServiceWorkerStdin?: boolean;
    serviceWorkerUrl?: string;
    warmupPython?: boolean;
}
export declare function parseStdinLines(stdin: string | readonly string[]): string[];
export declare class WorkerTransport implements RunnerTransport {
    private readonly createWorker;
    private readonly enableServiceWorkerStdin;
    private readonly serviceWorkerUrl;
    private readonly warmupPython;
    private readonly encoder;
    private activeWorker;
    private standbyWorker;
    private standbyLanguage;
    private standbyTimer;
    private onEvent;
    private stopTimer;
    private activeLanguage;
    private stdinMode;
    private maxInputBytes;
    private stopGraceMs;
    private stoppingCode;
    private runToken;
    private inputControl;
    private inputData;
    private interruptBuffer;
    private swSessionId;
    private swController;
    private awaitingSwSeq;
    private disposed;
    constructor(config?: WorkerTransportConfig);
    get isRunning(): boolean;
    warmup(language?: string): void;
    start(params: TransportRunParams, onEvent: (event: TransportEvent) => void): void;
    sendInput(line: string): boolean;
    sendEof(): boolean;
    stop(code: RunnerExitCode): void;
    dispose(): void;
    private scheduleStandbyWarmup;
    private clearStandbyTimer;
    private disposeStandbyWorker;
    private acquireWorker;
    private startWithServiceWorkerFallback;
    private launchWorker;
    private handleWorkerEvent;
    private finish;
    private cleanupWorker;
}
//# sourceMappingURL=worker-transport.d.ts.map