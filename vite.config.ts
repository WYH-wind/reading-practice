import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri 前端：固定 1420 端口（tauri.conf.json 的 devUrl 与之一致）
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "safari15",
    minify: "esbuild",
    sourcemap: false,
    outDir: "dist",
  },
});
