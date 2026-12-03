import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the browser only talks to Vite (port 5173). Vite forwards API
// calls and the WebSocket to the server, so there is no CORS to configure and
// the client uses the same relative URLs in development and production.
const API = process.env.ZUNO_API ?? "http://localhost:4000";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": API,
      "/ws": { target: API.replace(/^http/, "ws"), ws: true },
    },
  },
});
