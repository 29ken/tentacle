import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Split the heavy, slow-changing vendors into their own chunks so a change
        // to app code doesn't bust their cache. OSMD (the notation renderer) is by
        // far the largest dependency and almost never changes; React core is stable
        // too. Everything else node_modules is one "vendor" chunk; app code stays in
        // the entry. Returning undefined leaves a module in the default chunk.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("opensheetmusicdisplay")) return "osmd";
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          return "vendor";
        },
      },
    },
  },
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
