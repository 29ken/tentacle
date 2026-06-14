import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // host:true binds the dev server to the LAN IP (not just localhost) so the
    // iOS app/device can reach it during live reload — Capacitor points the app
    // at the machine's LAN IP automatically. strictPort keeps it on 5173 so the
    // URL Capacitor is told to load (`--port 5173`) always matches.
    host: true,
    port: 5173,
    strictPort: true,
  },
  // AudioWorklet modules are served from /public/worklets and registered at runtime;
  // they are intentionally NOT bundled (the Worklet global scope differs from the main thread).
});
