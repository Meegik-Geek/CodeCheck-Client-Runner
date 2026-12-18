import "./style.css";
import { RunnerEngine } from "./core";

interface PlaygroundPreset {
  id: string;
  label: string;
  language: "python" | "javascript";
  code: string;
}

const DEFAULT_CODE: Record<string, string> = {
  python: `name = input("Your name? ")
print(f"Hello, {name}!")

number = int(input("Enter a number: "))
print(f"Double: {number * 2}")
`,
  javascript: `const name = input("Your name? ");
console.log(\`Hello, \${name}!\`);

const number = Number(input("Enter a number: "));
console.log("Double:", number * 2);
`,
};

const PRESETS: readonly PlaygroundPreset[] = [
  {
    id: "interactive",
    label: "Інтерактивний input()",
    language: "python",
    code: DEFAULT_CODE.python,
  },
  {
    id: "network-probe",
    label: "Блокування мережі (fetch)",
    language: "python",
    code: `import js, urllib.request

print("js.fetch:", getattr(js, "fetch", None))
try:
    js.fetch("https://example.com")
except Exception as err:
    print("Blocked js.fetch:", type(err).__name__)

try:
    urllib.request.urlopen("https://example.com")
except Exception as err:
    print("Blocked urllib:", type(err).__name__)
`,
  },
  {
    id: "spoof-probe",
    label: "Захист postMessage",
    language: "javascript",
    code: `try {
  globalThis.postMessage({ type: "done", code: "completed" });
  console.log("Unexpected: postMessage succeeded");
} catch (err) {
  console.log("Blocked protocol spoofing:", err.message);
}
console.log("Execution finished safely.");
`,
  },
  {
    id: "oom-probe",
    label: "Ліміт RAM (QuickJS 48 MiB)",
    language: "javascript",
    code: `const chunks = [];
for (let i = 0; i < 16; i++) {
  chunks.push(new Uint8Array(4 * 1024 * 1024));
  console.log("Allocated MiB:", (i + 1) * 4);
}
`,
  },
  {
    id: "loop-probe",
    label: "Нескінченний цикл / Stop",
    language: "javascript",
    code: `console.log("Running infinite loop — click Stop or wait 10s timeout...");
while (true) {}
`,
  },
];

const REPO_URL = "https://github.com/Meegik-Geek/CodeCheck-Client-Runner";
const INSTALL_CMD = "npm install github:Meegik-Geek/CodeCheck-Client-Runner";
const EMBED_SNIPPET = `import { RunnerEngine } from "codecheck-client-runner";

const runner = new RunnerEngine({
  executionTimeoutMs: 10_000,
  sandbox: {
    url: "https://runner.yourapp.com/sandbox.html",
    allowSameOriginOnCrossOrigin: true,
  },
});

runner.on("stdout", ({ text }) => console.log(text));
runner.on("done", ({ code, status }) => console.log(code, status));

runner.run({
  language: "python",
  code: 'name = input()\\nprint(f"Hello, {name}!")',
  stdin: ["World"],
});`;

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Runner root element was not found");

root.innerHTML = `
  <main class="app-shell">
    <header class="topbar">
      <div>
        <p class="eyebrow">CODECHECK · BROWSER EXECUTION ENGINE</p>
        <h1>Client Runner</h1>
        <p class="subtitle">
          Ізольований рушій виконання коду на стороні клієнта (QuickJS-WASM + Pyodide + Cross-Origin Sandbox)
          з нульовим навантаженням на сервер.
        </p>
      </div>
      <div class="topbar-actions">
        <span class="local-badge"><span aria-hidden="true"></span> Виконання у браузері</span>
        <a class="repo-link" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub SDK ↗</a>
      </div>
    </header>

    <section class="highlights" aria-label="Ключові гарантії ядра">
      <article class="highlight-card">
        <h2>QuickJS + Pyodide WASM</h2>
        <p>JavaScript працює без <code>'unsafe-eval'</code> зі стелею 48 MiB WASM; Python — у прогрітому Pyodide зі standby-воркером.</p>
      </article>
      <article class="highlight-card">
        <h2>Ізоляція origin &amp; CSP</h2>
        <p>Окремий <code>sandbox.html</code> через <code>MessageChannel</code> та суворий Nginx CSP (<code>default-src 'none'</code>).</p>
      </article>
      <article class="highlight-card">
        <h2>3 режими stdin</h2>
        <p>Пакетний <code>batch</code> без <code>COOP/COEP</code>, інтерактивний <code>SharedArrayBuffer</code> та fallback на Service Worker.</p>
      </article>
      <article class="highlight-card">
        <h2>SDK для вбудовування</h2>
        <p>Чистий <code>RunnerEngine</code> без залежності від DOM та з нулем runtime-залежностей у <code>node_modules</code>.</p>
      </article>
    </section>

    <section class="toolbar" aria-label="Керування запуском">
      <label class="language-picker">
        <span>Мова</span>
        <select id="language">
          <option value="python">Python · Pyodide</option>
          <option value="javascript">JavaScript · QuickJS WASM</option>
          <option value="cpp" disabled>C++ · у планах</option>
          <option value="php" disabled>PHP · у планах</option>
        </select>
      </label>
      <div class="run-actions">
        <span id="run-status" class="run-status" role="status">Готовий</span>
        <button id="run" class="button button-primary" type="button">▶ Запустити</button>
        <button id="stop" class="button button-danger" type="button" disabled>■ Зупинити</button>
      </div>
    </section>

    <div class="presets-bar" aria-label="Сценарії перевірки">
      <span class="presets-label">Приклади та перевірка безпеки:</span>
      <div class="presets-list" id="presets-list"></div>
    </div>

    <section class="workspace" aria-label="Редактор і термінал">
      <div class="panel editor-panel">
        <div class="panel-heading">
          <span id="file-name">main.py</span>
          <span class="panel-hint">Ctrl/Cmd + Enter для запуску</span>
        </div>
        <textarea id="source" aria-label="Код програми" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
      </div>

      <section class="panel terminal-panel" aria-label="Термінал програми">
        <div class="panel-heading terminal-heading">
          <span>Термінал</span>
          <button id="clear" class="text-button" type="button">Очистити</button>
        </div>
        <pre id="terminal-output" class="terminal-output" aria-live="polite">Вивід програми з’явиться тут.
Введення надсилається рядками — введіть текст унизу й натисніть Enter.</pre>
        <form id="terminal-form" class="terminal-input-row">
          <span class="terminal-prompt" aria-hidden="true">›</span>
          <input id="terminal-input" type="text" autocomplete="off" spellcheck="false" aria-label="Введення до програми" disabled />
          <button id="send-input" class="text-button" type="submit" disabled>Надіслати</button>
          <button id="send-eof" class="text-button" type="button" disabled title="Передати кінець вводу">EOF</button>
        </form>
      </section>
    </section>

    <section class="sdk-section" aria-label="Підключення SDK в інший проєкт">
      <div class="sdk-header">
        <div>
          <h2>Встановлення та інтеграція SDK</h2>
          <p>Підключіть легке ядро <code>RunnerEngine</code> у свій сайт і запустіть <code>sandbox.html</code> на окремому origin.</p>
        </div>
        <div class="install-box">
          <code id="install-cmd">${INSTALL_CMD}</code>
          <button id="copy-install" class="text-button" type="button">Копіювати</button>
        </div>
      </div>
      <pre class="sdk-code"><code id="embed-snippet"></code></pre>
    </section>

    <footer class="footer">
      Python працює через Pyodide (WebAssembly); JavaScript — через QuickJS (WebAssembly).
      Код виконується на стороні клієнта; для рейтингового оцінювання дублюйте фінальну перевірку на сервері.
    </footer>
  </main>
`;

const languageSelect = document.querySelector<HTMLSelectElement>("#language")!;
const sourceEditor = document.querySelector<HTMLTextAreaElement>("#source")!;
const fileName = document.querySelector<HTMLSpanElement>("#file-name")!;
const statusLabel = document.querySelector<HTMLSpanElement>("#run-status")!;
const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const stopButton = document.querySelector<HTMLButtonElement>("#stop")!;
const clearButton = document.querySelector<HTMLButtonElement>("#clear")!;
const terminal = document.querySelector<HTMLPreElement>("#terminal-output")!;
const terminalForm = document.querySelector<HTMLFormElement>("#terminal-form")!;
const terminalInput = document.querySelector<HTMLInputElement>("#terminal-input")!;
const sendInputButton = document.querySelector<HTMLButtonElement>("#send-input")!;
const eofButton = document.querySelector<HTMLButtonElement>("#send-eof")!;
const presetsList = document.querySelector<HTMLDivElement>("#presets-list")!;
const copyInstallButton = document.querySelector<HTMLButtonElement>("#copy-install")!;
const embedSnippetEl = document.querySelector<HTMLElement>("#embed-snippet")!;

embedSnippetEl.textContent = EMBED_SNIPPET;

for (const preset of PRESETS) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "preset-chip";
  button.textContent = preset.label;
  button.addEventListener("click", () => {
    if (runner.isRunning) return;
    activeLanguage = preset.language;
    languageSelect.value = preset.language;
    fileName.textContent = preset.language === "python" ? "main.py" : "main.js";
    sourceEditor.value = preset.code;
    statusLabel.textContent = "Готовий";
  });
  presetsList.appendChild(button);
}

copyInstallButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(INSTALL_CMD);
    copyInstallButton.textContent = "Скопійовано";
    window.setTimeout(() => {
      copyInstallButton.textContent = "Копіювати";
    }, 1500);
  } catch {
    copyInstallButton.textContent = "Недоступно";
  }
});

const runner = new RunnerEngine({
  warmupPython: true,
  createWorker: () => new Worker(new URL("./runner.worker.ts", import.meta.url), { type: "classic" }),
});
let activeLanguage = "python";
let pendingTerminalChunks: string[] = [];
let terminalFlushRafId: number | undefined;

sourceEditor.value = DEFAULT_CODE.python;

function setTerminalInputEnabled(enabled: boolean): void {
  terminalInput.disabled = !enabled;
  sendInputButton.disabled = !enabled;
  eofButton.disabled = !enabled;
}

function setRunning(running: boolean): void {
  runButton.disabled = running;
  stopButton.disabled = !running;
  languageSelect.disabled = running;
  for (const chip of presetsList.querySelectorAll<HTMLButtonElement>("button")) {
    chip.disabled = running;
  }
  if (!running) {
    setTerminalInputEnabled(false);
  }
}

function flushTerminalOutput(): void {
  if (terminalFlushRafId !== undefined) {
    window.cancelAnimationFrame(terminalFlushRafId);
    terminalFlushRafId = undefined;
  }
  if (pendingTerminalChunks.length === 0) return;

  const text = pendingTerminalChunks.join("");
  pendingTerminalChunks = [];
  terminal.appendChild(document.createTextNode(text));
  terminal.scrollTop = terminal.scrollHeight;
}

function clearTerminal(): void {
  if (terminalFlushRafId !== undefined) {
    window.cancelAnimationFrame(terminalFlushRafId);
    terminalFlushRafId = undefined;
  }
  pendingTerminalChunks = [];
  terminal.textContent = "";
}

function appendOutput(text: string): void {
  if (!text) return;
  pendingTerminalChunks.push(text);
  if (terminalFlushRafId === undefined) {
    terminalFlushRafId = window.requestAnimationFrame(flushTerminalOutput);
  }
}

runner.on("status", ({ status }) => {
  statusLabel.textContent = status;
});

runner.on("ready", () => {
  setTerminalInputEnabled(true);
});

runner.on("stdout", ({ text }) => {
  appendOutput(text);
});

runner.on("stderr", ({ text }) => {
  appendOutput(text);
});

runner.on("input-needed", () => {
  flushTerminalOutput();
  setTerminalInputEnabled(true);
  terminalInput.focus();
});

runner.on("input-consumed", () => {
  setTerminalInputEnabled(true);
  terminalInput.focus();
});

runner.on("error", ({ message }) => {
  appendOutput(`\n${message}\n`);
  flushTerminalOutput();
});

runner.on("done", () => {
  flushTerminalOutput();
  setRunning(false);
  terminalInput.value = "";
});

function startExecution(): void {
  if (runner.isRunning) return;

  activeLanguage = languageSelect.value;
  clearTerminal();
  setRunning(true);

  const started = runner.run({
    language: activeLanguage,
    code: sourceEditor.value,
  });

  if (!started) {
    setRunning(false);
  }
}

languageSelect.addEventListener("change", () => {
  activeLanguage = languageSelect.value;
  fileName.textContent = activeLanguage === "python" ? "main.py" : "main.js";
  sourceEditor.value = DEFAULT_CODE[activeLanguage] ?? "";
  statusLabel.textContent = "Готовий";
});

runButton.addEventListener("click", startExecution);
stopButton.addEventListener("click", () => runner.stop());
clearButton.addEventListener("click", clearTerminal);

terminalForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const line = terminalInput.value;
  if (!runner.sendInput(line)) return;

  appendOutput(`${line}\n`);
  flushTerminalOutput();
  terminalInput.value = "";
  setTerminalInputEnabled(false);
});

eofButton.addEventListener("click", () => {
  if (runner.sendEof()) {
    setTerminalInputEnabled(false);
  }
});

sourceEditor.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    startExecution();
  }
});

window.addEventListener("beforeunload", () => runner.dispose());
