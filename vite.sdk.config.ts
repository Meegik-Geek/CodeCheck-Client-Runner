import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist-sdk",
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL("./src/core/index.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "index.js",
    },
    sourcemap: true,
    minify: false,
  },
});
