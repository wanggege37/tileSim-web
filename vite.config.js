import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { tilesimToolkit } from "./scripts/tilesim-toolkit.mjs";

export default defineConfig({
  plugins: [
    vue(),
    tilesimToolkit(),
    {
      name: "personal-build-marker",
      apply: (_config, env) => env.mode === "personal",
      transformIndexHtml() {
        return [{ tag: "meta", attrs: { name: "tilesim-entry", content: "personal" }, injectTo: "head" }];
      },
    },
  ],
  server: {
    port: 4173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:5173", changeOrigin: false } },
  },
  build: {
    target: "es2022",
    sourcemap: true,
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const moduleId = id.replaceAll("\\", "/");
          if (moduleId.includes("/node_modules/zrender/")) return "chart-renderer";
          if (moduleId.includes("/node_modules/echarts/")) return "chart-runtime";
        },
      },
    },
  },
  test: {
    exclude: [
      "tests/e2e/**",
      "tools/workbench-launcher/**",
      "tools/tilesim-cli/*.test.mjs", // These suites use node:test, not Vitest.
      "**/node_modules/**",
      "dist/**",
      "runtime/**", // Local backend archives have separate node:test suites.
      "output/**",
      "**/.build/**",
    ],
  },
});
