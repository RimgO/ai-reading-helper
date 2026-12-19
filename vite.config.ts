import { defineConfig } from "vite";

// GitHub Pages で https://<user>.github.io/ai-reading-helper/ に置く前提。
// 別の場所に置く場合は BASE を環境変数で上書きする。
export default defineConfig({
  base: process.env.BASE ?? "/ai-reading-helper/",
  server: { port: 6174 },
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  worker: { format: "es" },
});
