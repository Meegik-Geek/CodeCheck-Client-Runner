import type { HostToSandboxMessage, RunnerExitCode, RunnerWorkerEvent, SandboxToHostMessage, WorkerDoneCode } from "./types";
export declare function isPlainRecord(value: unknown): value is Record<string, unknown>;
export declare function isWorkerDoneCode(value: unknown): value is WorkerDoneCode;
export declare function isRunnerExitCode(value: unknown): value is RunnerExitCode;
export declare function parseWorkerEvent(raw: unknown): RunnerWorkerEvent | null;
export declare function parseHostToSandboxMessage(raw: unknown): HostToSandboxMessage | null;
export declare function parseSandboxToHostMessage(raw: unknown): SandboxToHostMessage | null;
//# sourceMappingURL=protocol.d.ts.map