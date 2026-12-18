import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// Built into ../public-web, which `BaseLine serve` serves. Fixed file names, so the
// server can list exactly what it serves.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "./src") },
      // The "Try the scanner" box runs ../src/rules.ts in the browser. Its Node-only imports
      // (used only by loadSources/scan, never by the page) point at small stubs.
      { find: /^node:fs$/, replacement: path.resolve(__dirname, "./src/lib/node-stubs/fs.ts") },
      { find: /^node:path$/, replacement: path.resolve(__dirname, "./src/lib/node-stubs/path.ts") },
      { find: /^\.\/git\.ts$/, replacement: path.resolve(__dirname, "./src/lib/node-stubs/git.ts") },
    ],
  },
  build: {
    outDir: "../public-web",
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        entryFileNames: "assets/app.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  // fs.allow: the scanner imports ../src/rules.ts, which is outside the Vite root.
  server: { fs: { allow: [".."] }, proxy: { "/api": "http://127.0.0.1:4317" } },
})
