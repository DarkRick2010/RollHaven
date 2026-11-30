import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [preact()],
  server: {
    port: 5173,
    strictPort: true,
    // Vite only allows localhost origins by default; Owlbear loads the manifest and iframes from its own origin.
    cors: { origin: ["https://www.owlbear.rodeo", "https://owlbear.rodeo"] },
  },
  build: {
    // MIT/Apache notices of bundled dependencies are stripped by minification: ship them in one file.
    license: { fileName: "THIRD-PARTY-LICENSES.md" },
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        background: resolve(import.meta.dirname, "background.html"),
        notify: resolve(import.meta.dirname, "notify.html"),
      },
    },
  },
  test: {
    environment: "node",
  },
});
