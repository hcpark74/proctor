import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8788",
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@mediapipe/tasks-vision")) {
            return "vendor_mediapipe";
          }

          if (id.includes("@cloudflare/realtimekit") || id.includes("@cloudflare/realtimekit-react")) {
            return "vendor_realtimekit";
          }

          if (id.includes("react") || id.includes("react-dom")) {
            return "vendor_react";
          }

          return undefined;
        },
      },
    },
  },
});
