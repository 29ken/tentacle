import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The CSP <meta> in index.html is a PRODUCTION artefact and has to come back out for
// `vite dev` / `npm run ios:live`: @vitejs/plugin-react injects its React Refresh
// preamble as an INLINE module script, and the policy's `script-src 'self'` blocks it —
// the dev app boots to a blank screen with one line in the console. The policy still
// LIVES in index.html rather than being injected here, because that is where a reviewer
// (and the next audit) looks for it; this only takes it away where it cannot work.
function stripCspForDevServer() {
  return {
    name: "tentacle-strip-csp-for-dev-server",
    apply: "serve" as const,
    transformIndexHtml(html: string) {
      // The policy has no ">" in it, so a single tag match is enough.
      return html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, "");
    },
  };
}

/**
 * Which output chunk a module belongs in. Split the heavy, slow-changing vendors into
 * their own chunks so a change to app code doesn't bust their cache. OSMD (the notation
 * renderer) is by far the largest dependency and almost never changes; React core is
 * stable too. Everything else in node_modules is one "vendor" chunk; app code stays in
 * the entry. Returning undefined leaves a module in the default chunk.
 *
 * The catch-all "vendor" chunk has a sharp edge: the entry imports it, so index.html
 * modulepreloads it, so EVERY package inside it is parsed at launch — even one that is
 * only ever reached through `await import()`. A package therefore only loads lazily if
 * it is BOTH dynamically imported at every call site AND carved out of "vendor" here;
 * miss the second half and the code-splitting is silently undone at bundle time.
 *
 * Firebase is exactly that case. state/firebaseAuth.ts imports `firebase/auth`
 * dynamically at all eight call sites (the only static import is `import type`, which is
 * erased), and nothing needs it at boot — a returning user's session is restored from
 * Tentacle's OWN token, not from Firebase — yet it still shipped in "vendor" and cost
 * ~234 kB of parse on every cold launch. Given its own chunk it drops out of the boot
 * preload entirely and loads on the first sign-in/up/out instead, which is already
 * waiting on a network token exchange.
 * three.js is the same case as Firebase: reached only through SkinHome's lazy
 * den/ceremony import (~360 kB minified of 3D engine for a screen most launches never
 * open), so it must not ride "vendor" into the boot preload. The trailing-slash match
 * keeps a future three-* package (three-stdlib and friends) from being swept in by name.
 *
 * pdfjs-dist is the same SIZE problem but only half the same shape, and the difference
 * matters. It is ~455 kB of the vendor chunk on its own, so leaving it there means every
 * launch that never opens a PDF still pays to fetch and compile a PDF engine. Carving it
 * out is necessary and stops app-code churn from busting its cache — and, since the
 * last static edge went (library/scanCompose.ts, reached from the entry via LibraryHome
 * → bulkActions, now `await import()`s pdfjs.ts; PdfReader was already React.lazy from
 * every screen that opens it), it is also what takes the engine OUT of the boot
 * preload: index.html's modulepreload list is react + vendor, and the 480 kB pdfjs
 * chunk is fetched the first time a PDF is opened or a scan composed (audit b3#43,
 * verified on the built index.html). Re-adding a static import of library/pdfjs.ts
 * anywhere the entry can reach would silently put it back.
 *
 * @sentry is the Firebase shape again, with a twist that hides it: boot/sentry.ts only
 * ever `await import()`s the SDK, behind `if (!dsn) return`, and while VITE_SENTRY_DSN is
 * unset at build time that branch is dead code, the import is dropped, and dist holds no
 * Sentry at all — so the build looks lazy without a carve-out. The day a DSN is pasted
 * into .env (which .env.example invites) the whole @sentry/react + browser + core graph
 * would land in "vendor" and be parsed on every cold launch, crash-free tuner launches
 * included, and sentry.ts's early-error latch would be waiting on a module that had
 * already been fetched synchronously. Naming it here now means setting the DSN changes
 * what is reported, not what boots.
 */
export function chunkFor(id: string): string | undefined {
  if (!id.includes("node_modules")) return undefined;
  if (id.includes("opensheetmusicdisplay")) return "osmd";
  if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
  if (/[\\/]node_modules[\\/](@firebase|firebase)[\\/]/.test(id)) return "firebase";
  if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) return "three";
  if (/[\\/]node_modules[\\/]pdfjs-dist[\\/]/.test(id)) return "pdfjs";
  if (/[\\/]node_modules[\\/]@sentry[\\/]/.test(id)) return "sentry";
  return "vendor";
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), stripCspForDevServer()],
  build: {
    rollupOptions: {
      output: {
        // See chunkFor above for why each carve-out exists.
        manualChunks: chunkFor,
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
