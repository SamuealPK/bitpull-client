import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api and /auth go to the app's server while trying it here (npm run dev).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:8788", "/auth": "http://127.0.0.1:8788" } },
});
