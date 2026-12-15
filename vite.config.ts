import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4630,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4631",
        changeOrigin: false,
      },
      "/healthz": {
        target: "http://127.0.0.1:4631",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
});
