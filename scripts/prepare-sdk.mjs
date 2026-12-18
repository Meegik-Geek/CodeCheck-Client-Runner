import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hasTypeScript = existsSync(resolve(rootDir, "node_modules", "typescript"));
const hasVite = existsSync(resolve(rootDir, "node_modules", "vite"));
const hasBuiltSdk = existsSync(resolve(rootDir, "dist-sdk", "index.js"));

if (hasTypeScript && hasVite) {
  execSync("npm run build:sdk", { cwd: rootDir, stdio: "inherit" });
} else if (!hasBuiltSdk) {
  console.warn(
    "[client-runner] dist-sdk/index.js is missing and devDependencies are not installed. Run `npm run build:sdk` before packing or committing.",
  );
}
