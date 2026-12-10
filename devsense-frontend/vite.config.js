import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const nodeBackendTarget =
  process.env.VITE_NODE_BACKEND_URL ||
  process.env.NODE_BACKEND_URL ||
  "http://localhost:5000";

// https://vite.dev/config/
export default defineConfig({
  envPrefix: ["VITE_", "Backend"],
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: nodeBackendTarget,
        changeOrigin: true,
        rewrite: (pathStr) => pathStr.replace(/^\/api/, "") || "/",
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "three-vendor": ["three", "@react-three/fiber", "@react-three/drei"],
          "d3-vendor": ["d3"],
          "mermaid-vendor": ["mermaid"],
        },
      },
    },
  },
});
