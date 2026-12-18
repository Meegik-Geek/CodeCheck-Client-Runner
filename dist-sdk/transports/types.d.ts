import type { RunnerExitCode } from "../types";
export interface TransportRunParams {
    language: string;
    code: string;
    stdin?: string | readonly string[];
    maxInputBytes: number;
    maxOutputChars: number;
    executionTimeoutMs: number;
    startupTimeoutMs: number;
    stopGraceMs: number;
}
export type TransportEvent = {
    type: "ready";
} | {
    type: "stdout";
    text: string;
} | {
    type: "stderr";
    text: string;
} | {
    type: "input-needed";
} | {
    type: "input-consumed";
} | {
    type: "status";
    status: string;
    code?: RunnerExitCode;
} | {
    type: "error";
    message: string;
} | {
    type: "done";
    code: RunnerExitCode;
};
export interface RunnerTransport {
    readonly isRunning: boolean;
    start(params: TransportRunParams, onEvent: (event: TransportEvent) => void): void;
    sendInput(line: string): boolean;
    sendEof(): boolean;
    stop(code: RunnerExitCode): void;
    dispose(): void;
}
//# sourceMappingURL=types.d.ts.map