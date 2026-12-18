# CodeCheck Client Runner

> **Мова / Language:** Українська · [English](README.md)

Ізольований браузерний рушій для виконання та компіляції коду (`RunnerEngine` SDK + кросс-оріджин WebAssembly-пісочниця). Створений для вбудовування в LMS-системи, освітні курси, інтерактивну документацію та онлайн-пісочниці з **нульовим навантаженням на обчислювальні ресурси сервера**.

---

## Основні можливості

- **JavaScript у QuickJS-WASM** — виконується всередині WebAssembly-віртуальної машини (`quickjs-emscripten-core`) із жорсткою стелею пам’яті `48 MiB` (`WebAssembly.Memory`), лімітом алокацій рантайму `32 MiB`, стеком `512 KiB` та перериванням за лічильником/часом. Не потребує `'unsafe-eval'` у CSP.
- **Python у Pyodide (WASM)** — працює на локально розгорнутому Pyodide (`0.27.7`) із `setInterruptBuffer`, рядковим інтерактивним `input()` та опціональним фоновим прогрівом standby-воркера (`warmupPython: true`) із гарантованим `worker.terminate()` після кожного запуску.
- **Три режими `stdin`** — пакетний `batch` (працює без `COOP`/`COEP` заголовків на основному сайті), інтерактивний `SharedArrayBuffer` (`sab`) та інтерактивний fallback через Service Worker + синхронний `XMLHttpRequest` (`sw-xhr`).
- **Кросс-оріджин `<iframe>` пісочниця** — `IframeSandboxTransport` піднімає headless-сторінку `sandbox.html` на окремому origin, перевіряє `event.origin` і `event.source`, переводить обмін у приватний `MessageChannel` та примусово знищує `<iframe>` при таймауті.
- **Hardening воркера й захист від зловживань** — перед запуском коду користувача вимикаються `postMessage`, `onmessage`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `BroadcastChannel`, `indexedDB`, `caches`, `importScripts` і `navigator.sendBeacon`; діють ліміти розміру коду (`128 KiB`), рядка вводу (`16 KiB`), виводу (`100 000` символів із батчингом) та часу виконання.
- **Готовність до двофазного пайплайну `compile -> run`** — типізований контракт `LanguageAdapter` із таймаутом компіляції, лімітом розміру бінарника та ефемерною квотованою ФС у пам’яті (`InMemoryVirtualFs`) для майбутніх WASM-мов (C++, PHP тощо).

---

## Архітектура

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Основний сайт (yourapp.com — cookies, токени, без обов’язкового COOP)    │
│                                                                          │
│   import { RunnerEngine } from "codecheck-client-runner";                │
│   └─ IframeSandboxTransport  ──(MessageChannel / строга схема)──┐        │
└─────────────────────────────────────────────────────────────────┼────────┘
                                                                  ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Окремий домен пісочниці (runner.yourapp.com — Nginx + суворий CSP)       │
│                                                                          │
│   sandbox.html  ──▶  WorkerTransport  ──▶  Dedicated Web Worker          │
│                                             ├─ Worker Lockdown           │
│                                             ├─ QuickJS-WASM (JS)         │
│                                             └─ Pyodide WASM (Python)     │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## Встановлення SDK

Пакет (`dist-sdk/`) має **нуль runtime-залежностей** (`pyodide` і `quickjs-emscripten` потрібні лише на боці контейнера/сервера пісочниці та не потрапляють у `node_modules` вашого основного фронтенду).

### Через npm (після публікації)

```bash
npm install codecheck-client-runner
```

### Напряму з GitHub

```bash
npm install github:Meegik-Geek/CodeCheck-Client-Runner
```

Або з архіву релізу (`.tgz`):

```bash
npm install https://github.com/Meegik-Geek/CodeCheck-Client-Runner/releases/download/v0.1.0/codecheck-client-runner-0.1.0.tgz
```

---

## Швидкий старт

### 1. Розгорніть ізольований сервер пісочниці (Production Docker + Nginx)

Розміщуйте сервіс пісочниці на **окремому домені або субдомені** (наприклад, `https://runner.yourapp.com`) без авторизаційних cookies і токенів основного сайту:

```powershell
docker compose up --build -d client-runner
```

Дозволені домени для вбудовування налаштовуються через змінні оточення в `compose.yaml` або на вашому сервері:

- `RUNNER_FRAME_ANCESTORS` — сайти, яким дозволено вбудовувати `/sandbox.html` (наприклад, `https://yourapp.com`)
- `RUNNER_CORP` — політика `Cross-Origin-Resource-Policy` для ресурсів (за замовчуванням `same-origin`)
- `RUNNER_SANDBOX_CORP` — політика `Cross-Origin-Resource-Policy` для `/sandbox.html` (за замовчуванням `cross-origin`)

### 2. Підключіть `RunnerEngine` в основному проєкті

```ts
import { RunnerEngine } from "codecheck-client-runner";

const runner = new RunnerEngine({
  executionTimeoutMs: 10_000,
  sandbox: {
    url: "https://runner.yourapp.com/sandbox.html",
    // Обов’язково, коли sandbox.html розміщено на окремому origin, щоб iframe міг
    // запускати власний Web Worker і завантажувати /pyodide/.
    // Якщо sandbox.url має той самий origin, що й сайт, SDK кине помилку.
    allowSameOriginOnCrossOrigin: true,
  },
});

runner.on("stdout", ({ text }) => console.log(text));
runner.on("stderr", ({ text }) => console.error(text));
runner.on("error", ({ message }) => console.error(message));
runner.on("done", ({ code, status }) => {
  console.log("Завершено:", code, status);
});

runner.run({
  language: "python",
  code: `name = input()\nprint(f"Привіт, {name}!")`,
  stdin: ["Світ"],
});
```

Для інтерактивного терміналу (покроковий `input()`):

```ts
runner.on("input-needed", () => {
  // Активуйте поле вводу в інтерфейсі та передайте рядок через:
  // runner.sendInput(line) або runner.sendEof()
});
```

---

## Довідник API SDK

### `new RunnerEngine(config?: RunnerConfig)`

| Параметр | За замовчуванням | Опис |
| :--- | :--- | :--- |
| `sandbox` | `undefined` | Конфігурація кросс-оріджин пісочниці `SandboxConfig` (`url`, `expectedOrigin`, `allowSameOriginOnCrossOrigin`, `allowedParentOrigin`, `readyTimeoutMs`, `container`). |
| `createWorker` / `workerUrl` | `undefined` | Пряма фабрика/URL воркера при роботі без `sandbox` (наприклад, в автономному playground). |
| `maxCodeBytes` | `131_072` (128 KiB) | Максимальний розмір коду в байтах до запуску воркера. |
| `maxInputBytes` | `16_384` (16 KiB) | Максимальна довжина одного рядка `stdin` у байтах. |
| `maxOutputChars` | `100_000` | Ліміт символів (`stdout` + `stderr`) за один запуск до обрізання та зупинки. |
| `executionTimeoutMs` | `10_000` | Таймаут виконання після готовності рантайму (`ready`). |
| `startupTimeoutMs` | `60_000` | Таймаут ініціалізації рантайму (`ready`). |
| `stopGraceMs` | `500` | Час очікування після сигналу переривання до примусового `worker.terminate()` / скидання `iframe`. |
| `warmupPython` | `false` | Фоновий прогрів чистого standby-воркера Pyodide у режимі прямого воркера. |
| `enableServiceWorkerStdin` | `false` | Вмикає `/runner-stdin-sw.js` для інтерактивного `input()` без `COOP`/`COEP`. |

### Методи та події

- **Методи:** `run(options)`, `sendInput(line)`, `sendEof()`, `stop(code?)`, `dispose()`, `on(event, listener)`, `off(event, listener)`
- **Події:** `ready`, `stdout`, `stderr`, `input-needed`, `input-consumed`, `status`, `error`, `done`
- **Коди завершення (`RUNNER_EXIT_CODES`):** `completed`, `interrupted`, `compile-error`, `runtime-error`, `time-limit`, `output-limit`, `startup-timeout`, `user-stopped`, `worker-error`, `input-too-long`, `sandbox-error`

---

## Модель безпеки та межа довіри

1. **Суворий CSP (без `'unsafe-eval'`)** — Nginx віддає політику:
   ```http
   Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors ...;
   ```
2. **Ізоляція origin** — завжди розміщуйте `sandbox.html` на **окремому домені/субдомені** без сесійних cookies чи токенів доступу. `IframeSandboxTransport` забороняє `allowSameOriginOnCrossOrigin: true`, якщо `sandbox.url` збігається з origin хоста.
3. **Межа довіри клієнтського виконання** — код виконується у браузері користувача. Рушій ідеально підходить для навчання, інтерактивної документації, тренажерів і локального дебагу (знімає 80–90% навантаження із серверних воркерів). Для іспитів, оцінок та античиту фінальну перевірку необхідно дублювати на довіреному серверному Judge.

---

## Локальна розробка та тестування

```powershell
# Dev-сервер (Vite із COOP/COEP заголовками)
docker compose --profile dev up --build

# Збірка SDK-пакету (dist-sdk/)
npm run build:sdk

# Збірка вебдодатку + sandbox (dist/)
npm run build

# Запуск Playwright Security & Abuse Suite проти продакшн Nginx
docker compose --profile test build client-runner e2e
docker compose --profile test run --rm e2e
docker compose --profile test down
```

### Автоматизовані тести безпеки (`tests/security.spec.ts`)

Перевіряють реальну збірку за Nginx у браузері Chromium:
- Суворий CSP (без `'unsafe-eval'` та `'unsafe-inline'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `CORP` та `immutable`-кешування для `/pyodide/` й `/assets/`.
- Виконання JS (QuickJS-WASM) та Python (Pyodide) з інтерактивним `input()` під суворим CSP.
- Блокування `fetch`, `XMLHttpRequest`, `WebSocket`, `import js; js.fetch(...)` і `urllib.request` назовні та на `localhost`.
- Захист від підміни протоколу `postMessage` із користувацького JS і Python.
- Стійкість до спаму в `stdout`, OOM-алокацій (стеля 48 MiB WASM у JS і `MemoryError` у Python), перевищення `MAX_INPUT_BYTES`, нескінченних циклів та ізоляцію від `document.cookie`, `localStorage` та `IndexedDB` батьківського сайту.

---

## Ліцензія

[MIT](LICENSE)
