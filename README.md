# CodeCheck Client Runner

> **Language / Мова:** English · [Українська](README.uk.md)

Isolated browser-side code execution and compilation engine (`RunnerEngine` SDK + cross-origin WebAssembly sandbox) designed to embed into LMS platforms, coding courses, interactive documentation, and online playgrounds with **zero server-side compute cost**.

---

## Key Capabilities

- **JavaScript inside QuickJS-WASM** — runs in a WebAssembly VM (`quickjs-emscripten-core`) with a hard `48 MiB` `WebAssembly.Memory` ceiling, `32 MiB` runtime malloc limit, `512 KiB` stack limit, and instruction-level interrupt handler. Requires **no** `'unsafe-eval'` in CSP.
- **Python inside Pyodide (WASM)** — runs locally served Pyodide (`0.27.7`) with `setInterruptBuffer`, line-by-line `input()`, and optional background standby worker pre-warming (`warmupPython: true`) followed by full `worker.terminate()` after each run.
- **Three `stdin` Modes** — supports preloaded `batch` stdin (works without `COOP`/`COEP` headers on the host site), `SharedArrayBuffer` interactive `stdin`, and a Service Worker + synchronous `XMLHttpRequest` interactive fallback (`sw-xhr`).
- **Cross-Origin `<iframe>` Sandbox** — `IframeSandboxTransport` mounts a headless `sandbox.html` on a dedicated origin, verifies `event.origin` and `event.source`, upgrades to a private `MessageChannel`, and force-destroys the iframe on timeout.
- **Worker Hardening & Abuse Protection** — disables `postMessage`, `onmessage`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `BroadcastChannel`, `indexedDB`, `caches`, `importScripts`, and `navigator.sendBeacon` before executing user code; enforces code size (`128 KiB`), input size (`16 KiB`), output size (`100,000` chars with output batching), and execution timeouts.
- **Two-Phase `compile -> run` Pipeline Ready** — typed `LanguageAdapter` contract with compilation timeouts, binary size limits, and an ephemeral quota-enforced `InMemoryVirtualFs` for future compiled/WASM runtimes (C++, PHP, etc.).

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Host Application (yourapp.com — cookies, auth tokens, no COOP required) │
│                                                                         │
│   import { RunnerEngine } from "codecheck-client-runner";               │
│   └─ IframeSandboxTransport  ──(MessageChannel / strict schema)──┐      │
└──────────────────────────────────────────────────────────────────┼──────┘
                                                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Dedicated Sandbox Origin (runner.yourapp.com — Nginx + strict CSP)      │
│                                                                         │
│   sandbox.html  ──▶  WorkerTransport  ──▶  Dedicated Web Worker         │
│                                             ├─ Worker Lockdown          │
│                                             ├─ QuickJS-WASM (JS)        │
│                                             └─ Pyodide WASM (Python)    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Installation

The SDK package (`dist-sdk/`) has **zero runtime dependencies** (`pyodide` and `quickjs-emscripten` live on the sandbox server image, not inside your host app's `node_modules`).

### Via npm (once published)

```bash
npm install codecheck-client-runner
```

### Directly from GitHub

```bash
npm install github:Meegik-Geek/CodeCheck-Client-Runner
```

Or install a tagged release tarball directly:

```bash
npm install https://github.com/Meegik-Geek/CodeCheck-Client-Runner/releases/download/v0.1.0/codecheck-client-runner-0.1.0.tgz
```

---

## Quick Start

### 1. Deploy the Isolated Sandbox Origin (Production Docker + Nginx)

Run the sandbox runtime on a **separate domain/subdomain** (for example `https://runner.yourapp.com`) with no authentication cookies or user credentials:

```powershell
docker compose up --build -d client-runner
```

Configure the allowed host origins via environment variables in `compose.yaml` or your container platform:

- `RUNNER_FRAME_ANCESTORS` — origins permitted to embed `/sandbox.html` (e.g. `https://yourapp.com`)
- `RUNNER_CORP` — `Cross-Origin-Resource-Policy` for core assets (default: `same-origin`)
- `RUNNER_SANDBOX_CORP` — `Cross-Origin-Resource-Policy` for `/sandbox.html` (default: `cross-origin`)

### 2. Embed `RunnerEngine` in Your Host Application

```ts
import { RunnerEngine } from "codecheck-client-runner";

const runner = new RunnerEngine({
  executionTimeoutMs: 10_000,
  sandbox: {
    url: "https://runner.yourapp.com/sandbox.html",
    // Required when sandbox.html is hosted on a dedicated separate origin so the
    // iframe can spawn its own Web Worker and load /pyodide/ assets.
    // Throws if sandbox.url shares the host page's origin.
    allowSameOriginOnCrossOrigin: true,
  },
});

runner.on("stdout", ({ text }) => console.log(text));
runner.on("stderr", ({ text }) => console.error(text));
runner.on("error", ({ message }) => console.error(message));
runner.on("done", ({ code, status }) => {
  console.log("Finished:", code, status);
});

runner.run({
  language: "python",
  code: `name = input()\nprint(f"Hello, {name}!")`,
  stdin: ["World"],
});
```

For interactive terminal sessions (prompt-by-prompt `input()`):

```ts
runner.on("input-needed", () => {
  // Enable your terminal input box and submit with:
  // runner.sendInput(line) or runner.sendEof()
});
```

---

## SDK API Reference

### `new RunnerEngine(config?: RunnerConfig)`

| Option | Default | Description |
| :--- | :--- | :--- |
| `sandbox` | `undefined` | Cross-origin `SandboxConfig` (`url`, `expectedOrigin`, `allowSameOriginOnCrossOrigin`, `allowedParentOrigin`, `readyTimeoutMs`, `container`). |
| `createWorker` / `workerUrl` | `undefined` | Direct Web Worker factory/URL when running without `sandbox` (e.g. standalone playground). |
| `maxCodeBytes` | `131_072` (128 KiB) | Rejects source code larger than this byte length before spawning a worker. |
| `maxInputBytes` | `16_384` (16 KiB) | Maximum encoded byte length per `stdin` line. |
| `maxOutputChars` | `100_000` | Maximum combined `stdout`/`stderr` characters per run before truncation and termination. |
| `executionTimeoutMs` | `10_000` | Hard execution timeout after runtime `ready`. |
| `startupTimeoutMs` | `60_000` | Timeout waiting for runtime initialization (`ready`). |
| `stopGraceMs` | `500` | Grace period after interrupt signal before `worker.terminate()` / iframe reset. |
| `warmupPython` | `false` | Pre-warms a clean standby Pyodide worker in direct-worker mode. |
| `enableServiceWorkerStdin` | `false` | Enables `/runner-stdin-sw.js` fallback for interactive `input()` without `COOP`/`COEP`. |

### Methods & Events

- **Methods:** `run(options)`, `sendInput(line)`, `sendEof()`, `stop(code?)`, `dispose()`, `on(event, listener)`, `off(event, listener)`
- **Events:** `ready`, `stdout`, `stderr`, `input-needed`, `input-consumed`, `status`, `error`, `done`
- **Exit codes (`RUNNER_EXIT_CODES`):** `completed`, `interrupted`, `compile-error`, `runtime-error`, `time-limit`, `output-limit`, `startup-timeout`, `user-stopped`, `worker-error`, `input-too-long`, `sandbox-error`

---

## Security Model & Trust Boundary

1. **Strict CSP (without `'unsafe-eval'`)** — Nginx serves:
   ```http
   Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors ...;
   ```
2. **Host Isolation** — always host `sandbox.html` on a **separate origin** without authentication cookies or sensitive API tokens. `IframeSandboxTransport` refuses `allowSameOriginOnCrossOrigin: true` if `sandbox.url` shares the host origin.
3. **Client-Side Trust Boundary** — code executes on the user's machine. This engine is ideal for learning playgrounds, interactive docs, local debugging, and reducing server judge load by 80–90%. For anti-cheat grading, exams, or competitive judging, always re-run final submissions on a trusted server judge.

---

## Local Development & Testing

```powershell
# Development server (Vite with COOP/COEP headers)
docker compose --profile dev up --build

# Build the npm/GitHub SDK bundle (dist-sdk/)
npm run build:sdk

# Build the standalone web + sandbox app (dist/)
npm run build

# Run the Playwright Security & Abuse Suite against production Nginx
docker compose --profile test build client-runner e2e
docker compose --profile test run --rm e2e
docker compose --profile test down
```

### Automated Security Suite (`tests/security.spec.ts`)

Verifies in real Chromium against the production Nginx build:
- Strict CSP (`no 'unsafe-eval'`, `no 'unsafe-inline'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `CORP`, and `immutable` caching on `/pyodide/` & `/assets/`.
- QuickJS-WASM & Pyodide execution with interactive `input()` under strict CSP.
- Blocking of `fetch`, `XMLHttpRequest`, `WebSocket`, `import js; js.fetch(...)`, and `urllib.request` to both external and `localhost` targets.
- Resistance to `postMessage` protocol spoofing from user JS and Python.
- Resilience against `stdout` floods, OOM allocations (48 MiB WASM ceiling in JS, `MemoryError` in Python), oversized `stdin`, infinite loops, and cross-origin isolation from host `document.cookie`, `localStorage`, and `IndexedDB`.

---

## License

[MIT](LICENSE)
