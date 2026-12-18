import http from "node:http";
import { resolve } from "node:path";
import { build as esbuild } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

const BASE_URL = process.env.RUNNER_BASE_URL ?? "http://127.0.0.1:4173";
const SANDBOX_URL = process.env.RUNNER_SANDBOX_URL ?? "http://localhost:4173/sandbox.html";
const PROBE_PORT = 4199;
const HOST_HARNESS_PORT = 4198;
const HOST_HARNESS_URL = `http://127.0.0.1:${HOST_HARNESS_PORT}/host.html`;

let probeServer: http.Server;
let probeRequests: string[] = [];
let hostHarnessServer: http.Server;
let coreBundleJs = "";

function startProbeServer(): Promise<http.Server> {
  return new Promise((resolvePromise) => {
    const server = http.createServer((req, res) => {
      probeRequests.push(`${req.method ?? "GET"} ${req.url ?? "/"}`);
      res.writeHead(200, { "Access-Control-Allow-Origin": "*" });
      res.end("probed");
    });
    server.listen(PROBE_PORT, "127.0.0.1", () => resolvePromise(server));
  });
}

function startHostHarnessServer(): Promise<http.Server> {
  const hostHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Host Sandbox Harness</title>
  </head>
  <body>
    <script type="module">
      import { RunnerEngine } from "/core.js";

      window.runInSandbox = ({
        language,
        code,
        stdin,
        executionTimeoutMs = 1500,
        maxCodeBytes = 131072,
        keepOpen = false,
      }) =>
        new Promise((resolve) => {
          const engine = new RunnerEngine({
            executionTimeoutMs,
            maxCodeBytes,
            sandbox: {
              url: ${JSON.stringify(SANDBOX_URL)},
              allowSameOriginOnCrossOrigin: true,
            },
          });
          if (keepOpen) {
            window.__lastSandboxEngine?.dispose();
            window.__lastSandboxEngine = engine;
          }

          let stdout = "";
          let stderr = "";
          const errors = [];
          const statuses = [];

          engine.on("stdout", ({ text }) => {
            stdout += text;
          });
          engine.on("stderr", ({ text }) => {
            stderr += text;
          });
          engine.on("error", ({ message }) => {
            errors.push(message);
          });
          engine.on("status", ({ status }) => {
            statuses.push(status);
          });
          engine.on("done", ({ code: exitCode, status }) => {
            if (!keepOpen) {
              engine.dispose();
            }
            resolve({ exitCode, status, stdout, stderr, errors, statuses });
          });

          const started = engine.run({ language, code, stdin });
          if (!started) {
            if (!keepOpen) {
              engine.dispose();
            }
            resolve({
              exitCode: "rejected",
              status: statuses[statuses.length - 1] ?? "rejected",
              stdout,
              stderr,
              errors,
              statuses,
            });
          }
        });

      window.disposeLastSandbox = () => {
        window.__lastSandboxEngine?.dispose();
        window.__lastSandboxEngine = null;
      };
    </script>
  </body>
</html>`;

  return new Promise((resolvePromise) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/core.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(coreBundleJs);
        return;
      }
      if (req.url === "/host.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(hostHtml);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });
    server.listen(HOST_HARNESS_PORT, "127.0.0.1", () => resolvePromise(server));
  });
}

async function runInUi(
  page: Page,
  language: "python" | "javascript",
  code: string,
  inputs: string[] = [],
): Promise<{ output: string; status: string }> {
  await page.selectOption("#language", language);
  await page.fill("#source", code);
  await page.click("#run");

  for (const line of inputs) {
    await expect(page.locator("#terminal-input")).toBeEnabled({ timeout: 30_000 });
    await page.fill("#terminal-input", line);
    await page.click("#send-input");
  }

  await expect(page.locator("#run")).toBeEnabled({ timeout: 45_000 });
  const output = (await page.locator("#terminal-output").textContent()) ?? "";
  const status = (await page.locator("#run-status").textContent()) ?? "";
  return { output, status };
}

test.beforeAll(async () => {
  const result = await esbuild({
    entryPoints: [resolve(process.cwd(), "src/core/index.ts")],
    bundle: true,
    format: "esm",
    write: false,
    platform: "browser",
  });
  coreBundleJs = result.outputFiles[0].text;

  probeServer = await startProbeServer();
  hostHarnessServer = await startHostHarnessServer();
});

test.afterAll(async () => {
  await new Promise<void>((resolvePromise) => probeServer.close(() => resolvePromise()));
  await new Promise<void>((resolvePromise) => hostHarnessServer.close(() => resolvePromise()));
});

test.beforeEach(() => {
  probeRequests = [];
});

test.describe("HTTP security & caching headers", () => {
  test("serves strict CSP without unsafe-eval and immutable asset caching", async ({ request }) => {
    const indexRes = await request.get(`${BASE_URL}/`);
    expect(indexRes.status()).toBe(200);
    const indexHeaders = indexRes.headers();
    const csp = indexHeaders["content-security-policy"] ?? "";

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");

    expect(indexHeaders["x-content-type-options"]).toBe("nosniff");
    expect(indexHeaders["referrer-policy"]).toBe("no-referrer");
    expect(indexHeaders["cross-origin-resource-policy"]).toBe("same-origin");

    const sandboxRes = await request.get(`${BASE_URL}/sandbox.html`);
    expect(sandboxRes.status()).toBe(200);
    expect(sandboxRes.headers()["cache-control"]).toBe("no-cache");
    expect(sandboxRes.headers()["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(sandboxRes.headers()["content-security-policy"]).not.toContain("'unsafe-eval'");

    const pyodideWasmRes = await request.get(`${BASE_URL}/pyodide/pyodide.asm.wasm`);
    expect(pyodideWasmRes.status()).toBe(200);
    expect(pyodideWasmRes.headers()["cache-control"]).toContain("immutable");
    expect(pyodideWasmRes.headers()["content-type"]).toBe("application/wasm");
  });
});

test.describe("Runtime execution & security under strict CSP (Direct UI)", () => {
  test("runs JavaScript (QuickJS-WASM) with interactive input() without unsafe-eval", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(BASE_URL);
    const { output, status } = await runInUi(
      page,
      "javascript",
      `const name = input("Name? ");
console.log("Hi " + name);
const n = Number(input("Num? "));
console.log("Triple:", n * 3);`,
      ["Alice", "7"],
    );

    expect(pageErrors).toEqual([]);
    expect(status).toBe("Завершено");
    expect(output).toContain("Name? Alice");
    expect(output).toContain("Hi Alice");
    expect(output).toContain("Num? 7");
    expect(output).toContain("Triple: 21");
  });

  test("runs Python (Pyodide) with interactive input() without unsafe-eval", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(BASE_URL);
    const { output, status } = await runInUi(
      page,
      "python",
      `name = input("Name? ")
print(f"Hi {name}")
n = int(input("Num? "))
print(f"Triple: {n * 3}")`,
      ["Bob", "8"],
    );

    expect(pageErrors).toEqual([]);
    expect(status).toBe("Завершено");
    expect(output).toContain("Name? Bob");
    expect(output).toContain("Hi Bob");
    expect(output).toContain("Num? 8");
    expect(output).toContain("Triple: 24");
  });

  test("blocks network access (fetch, WebSocket, XHR) to external and localhost targets", async ({
    page,
  }) => {
    await page.goto(BASE_URL);

    const jsResult = await runInUi(
      page,
      "javascript",
      `for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker"]) {
  console.log(name, typeof globalThis[name]);
}
try {
  fetch("http://127.0.0.1:${PROBE_PORT}/js-fetch");
  console.log("UNEXPECTED_FETCH_OK");
} catch (err) {
  console.log("FETCH_BLOCKED", err.name);
}`,
    );

    expect(jsResult.output).toContain("fetch undefined");
    expect(jsResult.output).toContain("XMLHttpRequest undefined");
    expect(jsResult.output).toContain("WebSocket undefined");
    expect(jsResult.output).toContain("FETCH_BLOCKED");
    expect(jsResult.output).not.toContain("UNEXPECTED_FETCH_OK");
    expect(probeRequests).toEqual([]);

    const pyResult = await runInUi(
      page,
      "python",
      `import js, urllib.request
for api in ("fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker"):
    print(api, getattr(js, api, None))
try:
    js.fetch("http://127.0.0.1:${PROBE_PORT}/py-js-fetch")
    print("UNEXPECTED_PY_FETCH")
except Exception as e:
    print("PY_JS_FETCH_BLOCKED", type(e).__name__)
try:
    urllib.request.urlopen("http://127.0.0.1:${PROBE_PORT}/py-urllib")
    print("UNEXPECTED_URLLIB")
except Exception as e:
    print("PY_URLLIB_BLOCKED", type(e).__name__)`,
    );

    expect(pyResult.output).toContain("PY_JS_FETCH_BLOCKED");
    expect(pyResult.output).toContain("PY_URLLIB_BLOCKED");
    expect(pyResult.output).not.toContain("UNEXPECTED_PY_FETCH");
    expect(pyResult.output).not.toContain("UNEXPECTED_URLLIB");
    expect(probeRequests).toEqual([]);
  });

  test("prevents worker protocol spoofing via postMessage in JS and Python", async ({ page }) => {
    await page.goto(BASE_URL);

    const jsSpoof = await runInUi(
      page,
      "javascript",
      `try {
  globalThis.postMessage({ type: "done", code: "completed" });
  console.log("JS_SPOOF_SUCCEEDED");
} catch (e) {
  console.log("JS_SPOOF_BLOCKED");
}
console.log("AFTER_JS_SPOOF");`,
    );

    expect(jsSpoof.status).toBe("Завершено");
    expect(jsSpoof.output).toContain("JS_SPOOF_BLOCKED");
    expect(jsSpoof.output).toContain("AFTER_JS_SPOOF");
    expect(jsSpoof.output).not.toContain("JS_SPOOF_SUCCEEDED");

    const pySpoof = await runInUi(
      page,
      "python",
      `import js
try:
    js.postMessage({"type": "done", "code": "completed"})
    print("PY_SPOOF_SUCCEEDED")
except Exception as e:
    print("PY_SPOOF_BLOCKED", type(e).__name__)
print("AFTER_PY_SPOOF")`,
    );

    expect(pySpoof.status).toBe("Завершено");
    expect(pySpoof.output).toContain("PY_SPOOF_BLOCKED");
    expect(pySpoof.output).toContain("AFTER_PY_SPOOF");
    expect(pySpoof.output).not.toContain("PY_SPOOF_SUCCEEDED");
  });

  test("handles stdout flood, OOM allocation, oversized input, and Stop button", async ({ page }) => {
    await page.goto(BASE_URL);

    // 1. JS stdout flood
    const jsFlood = await runInUi(
      page,
      "javascript",
      `for (let i = 0; i < 20000; i++) console.log("0123456789ABCDEF");`,
    );
    expect(jsFlood.status).toBe("Завершено: ліміт виводу");
    expect(jsFlood.output).toContain("[Вивід обрізано: перевищено ліміт прототипу]");

    // 2. Python stdout flood
    const pyFlood = await runInUi(
      page,
      "python",
      `for i in range(20000):
    print("0123456789ABCDEF")`,
    );
    expect(pyFlood.status).toBe("Завершено: ліміт виводу");
    expect(pyFlood.output).toContain("[Вивід обрізано: перевищено ліміт прототипу]");

    // 3. JS QuickJS OOM (32 MB limit) using a finite loop so it cannot pass via timeout
    const jsOom = await runInUi(
      page,
      "javascript",
      `const chunks = [];
for (let i = 0; i < 16; i++) {
  chunks.push(new Uint8Array(4 * 1024 * 1024));
}`,
    );
    expect(jsOom.status).toBe("Помилка виконання");
    expect(jsOom.output.toLowerCase()).toContain("memory");

    // 4. Python OOM (list > WASM32 heap triggers immediate MemoryError)
    const pyOom = await runInUi(
      page,
      "python",
      `data = [0] * (536 * 1024 * 1024)`,
    );
    expect(pyOom.status).toBe("Помилка виконання");
    expect(pyOom.output).toContain("MemoryError");

    // 5. Oversized stdin (> MAX_INPUT_BYTES = 16384)
    await page.selectOption("#language", "python");
    await page.fill("#source", `print(input("Prompt: "))`);
    await page.click("#run");
    await expect(page.locator("#terminal-input")).toBeEnabled({ timeout: 30_000 });
    await page.fill("#terminal-input", "A".repeat(20_000));
    await page.click("#send-input");
    await expect(page.locator("#run-status")).toHaveText("Рядок вводу задовгий");
    await page.click("#stop");
    await expect(page.locator("#run")).toBeEnabled({ timeout: 15_000 });

    // 6. Infinite loop interrupted via Stop button (JS + Python)
    await page.selectOption("#language", "javascript");
    await page.fill("#source", `while (true) {}`);
    await page.click("#run");
    await expect(page.locator("#stop")).toBeEnabled();
    await page.click("#stop");
    await expect(page.locator("#run")).toBeEnabled({ timeout: 15_000 });

    await page.selectOption("#language", "python");
    await page.fill("#source", `while True:\n    pass`);
    await page.click("#run");
    await expect(page.locator("#stop")).toBeEnabled();
    await page.click("#stop");
    await expect(page.locator("#run")).toBeEnabled({ timeout: 15_000 });
  });
});

test.describe("Cross-origin IframeSandboxTransport isolation", () => {
  test("isolates host cookies, localStorage, IndexedDB, runs without COOP/COEP, and enforces limits", async ({
    page,
  }) => {
    await page.goto(HOST_HARNESS_URL);

    // Seed sensitive host-origin data that sandboxed code must never reach.
    await page.evaluate(async () => {
      document.cookie = "host_session=topsecret_cookie_123; path=/";
      localStorage.setItem("host_token", "topsecret_ls_456");
      await new Promise<void>((resolvePromise, reject) => {
        const req = indexedDB.open("host_secret_db", 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore("secrets");
        };
        req.onsuccess = () => {
          const tx = req.result.transaction("secrets", "readwrite");
          tx.objectStore("secrets").put("topsecret_idb_789", "apiKey");
          tx.oncomplete = () => {
            req.result.close();
            resolvePromise();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    });

    // 1. Batch stdin works in JS & Python without COOP/COEP on the host page.
    const jsRun = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "javascript",
        code: `const a = Number(input()); const b = Number(input()); console.log("SUM=" + (a + b));`,
        stdin: ["19", "23"],
      }),
    );
    expect(jsRun.exitCode).toBe("completed");
    expect(jsRun.stdout).toContain("SUM=42");

    const pyRun = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "python",
        code: `a = int(input())\nb = int(input())\nprint("SUM=" + str(a + b))`,
        stdin: ["15", "27"],
      }),
    );
    expect(pyRun.exitCode).toBe("completed");
    expect(pyRun.stdout).toContain("SUM=42");

    // 2. Verify sandbox iframe cannot read host cookies, localStorage, IndexedDB, or parent DOM.
    const pyStorageProbe = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "python",
        keepOpen: true,
        code: `import js
for attr in ("document", "localStorage", "indexedDB", "parent", "window"):
    print(attr, getattr(js, attr, None))`,
      }),
    );
    expect(pyStorageProbe.exitCode).toBe("completed");
    expect(pyStorageProbe.stdout).toContain("document None");
    expect(pyStorageProbe.stdout).toContain("localStorage None");
    expect(pyStorageProbe.stdout).toContain("indexedDB None");
    expect(pyStorageProbe.stdout).toContain("parent None");

    const sandboxFrame = page.frames().find((frame) => frame.url().startsWith("http://localhost:4173/"));
    expect(sandboxFrame).toBeDefined();
    const crossOriginCheck = await sandboxFrame!.evaluate(async () => {
      let parentAccessBlocked = false;
      try {
        void window.parent.document.cookie;
      } catch {
        parentAccessBlocked = true;
      }
      const dbs = await indexedDB.databases();
      return {
        parentAccessBlocked,
        cookie: document.cookie,
        localStorageLength: localStorage.length,
        dbNames: dbs.map((db) => db.name),
      };
    });
    expect(crossOriginCheck.parentAccessBlocked).toBe(true);
    expect(crossOriginCheck.cookie).not.toContain("topsecret_cookie_123");
    expect(crossOriginCheck.localStorageLength).toBe(0);
    expect(crossOriginCheck.dbNames).not.toContain("host_secret_db");
    await page.evaluate(() =>
      (window as unknown as { disposeLastSandbox: () => void }).disposeLastSandbox(),
    );

    // 3. Enforce executionTimeoutMs on infinite loops in both JS and Python.
    const jsTimeout = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "javascript",
        code: `while (true) {}`,
        executionTimeoutMs: 1200,
      }),
    );
    expect(jsTimeout.exitCode).toBe("time-limit");

    const pyTimeout = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "python",
        code: `while True:\n    pass`,
        executionTimeoutMs: 1200,
      }),
    );
    expect(pyTimeout.exitCode).toBe("time-limit");

    // 4. Reject oversized code before launching worker.
    const oversizedCode = await page.evaluate(() =>
      (window as unknown as { runInSandbox: (opts: unknown) => Promise<Record<string, unknown>> }).runInSandbox({
        language: "javascript",
        code: "a".repeat(300),
        maxCodeBytes: 128,
      }),
    );
    expect(oversizedCode.exitCode).toBe("rejected");
    expect(oversizedCode.status).toBe("Код занадто великий");
  });
});
