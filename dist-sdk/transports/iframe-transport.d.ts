import type { RunnerExitCode, SandboxConfig } from "../types";
import type { RunnerTransport, TransportEvent, TransportRunParams } from "./types";
export declare class IframeSandboxTransport implements RunnerTransport {
    private readonly sandboxUrl;
    private readonly expectedOrigin;
    private readonly sandboxAttr;
    private readonly readyTimeoutMs;
    private readonly container;
    private iframe;
    private port;
    private sandboxReady;
    private pendingStart;
    private onEvent;
    private running;
    private stoppingCode;
    private readyTimer;
    private forceDestroyTimer;
    private disposed;
    private readonly handleWindowMessage;
    constructor(config: SandboxConfig);
    get isRunning(): boolean;
    start(params: TransportRunParams, onEvent: (event: TransportEvent) => void): void;
    sendInput(line: string): boolean;
    sendEof(): boolean;
    stop(code: RunnerExitCode): void;
    dispose(): void;
    private mountIframe;
    private completeHandshake;
    private dispatchPendingStart;
    private handleSandboxMessage;
    private postToSandbox;
    private finishRun;
    private forceResetSandbox;
    private failStart;
    private destroyIframe;
}
//# sourceMappingURL=iframe-transport.d.ts.map