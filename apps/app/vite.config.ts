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
        //
        // The catch-all "vendor" chunk has a sharp edge: the entry imports it, so
        // index.html modulepreloads it, so EVERY package inside it is parsed at
        // launch — even one that is only ever reached through `await import()`.
        // A package therefore only loads lazily if it is BOTH dynamically imported
        // at every call site AND carved out of "vendor" here; miss the second half
        // and the code-splitting is silently undone at bundle time.
        //
        // Firebase is exactly that case. state/firebaseAuth.ts imports
        // `firebase/auth` dynamically at all eight call sites (the only static
        // import is `import type`, which is erased), and nothing needs it at boot —
        // a returning user's session is restored from Tentacle's OWN token, not
        // from Firebase — yet it still shipped in "vendor" and cost ~234 kB of
        // parse on every cold launch. Given its own chunk it drops out of the boot
        // preload entirely and loads on the first sign-in/up/out instead, which is
        // already waiting on a network token exchange.
        // three.js is the same case as Firebase: reached only through SkinHome's
        // lazy den/ceremony import (~360 kB minified of 3D engine for a screen
        // most launches never open), so it must not ride "vendor" into the boot
        // preload. The trailing-slash match keeps a future three-* package
        // (three-stdlib and friends) from being swept in by name.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("opensheetmusicdisplay")) return "osmd";
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          if (/[\\/]node_modules[\\/](@firebase|firebase)[\\/]/.test(id)) return "firebase";
          if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) return "three";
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
