import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  // AudioWorklet modules are served from /public/worklets and registered at runtime;
  // they are intentionally NOT bundled (the Worklet global scope differs from the main thread).
});
