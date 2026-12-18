import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  worker: {
    format: "iife",
  },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        sandbox: fileURLToPath(new URL("./sandbox.html", import.meta.url)),
      },
    },
  },
  server: {
    host: "0.0.0.0",
    headers: isolationHeaders,
  },
  preview: {
    host: "0.0.0.0",
    headers: isolationHeaders,
  },
});
