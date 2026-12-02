import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // The API server (npm run server in the repo root) handles /api.
    proxy: { "/api": "http://localhost:3001" },
  },
});
