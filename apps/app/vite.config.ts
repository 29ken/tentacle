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
 * preload: index.html's modulepreload list is react + vendor (+ the bundler's tiny
 * runtime helper), and the 480 kB pdfjs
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
 *
 * The bundler's own virtual modules (ids starting with "\0": Vite's modulepreload
 * helper and polyfill, rolldown's dynamic-import helper) ride "vendor" too, and it is
 * not cosmetic. The preload helper is imported by every chunk that contains a dynamic
 * import — the entry, the lazy screens AND pdfjs-dist — so wherever it lands, every one
 * of those chunks gains a static edge to that chunk. Left to rolldown it lands in the
 * first group whose module depends on it, which was "pdfjs": 430 kB of PDF engine
 * modulepreloaded on every launch because a 1 kB helper lived inside it. In the entry
 * it is worse — "vendor" imports the helper as well, and an entry that imports vendor
 * while vendor imports the entry is a chunk cycle, which is how a minified bundle
 * throws "cannot access before initialization" on a phone. "vendor" is already on the
 * boot path and nothing in it needs a lazy chunk, so it is the one chunk the helper
 * can sit in without dragging anything else onto the launch.
 */
export function chunkFor(id: string): string | undefined {
  if (id.startsWith("\0")) return "vendor";
  if (!id.includes("node_modules")) return undefined;
  if (id.includes("opensheetmusicdisplay")) return "osmd";
  if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
  if (/[\\/]node_modules[\\/](@firebase|firebase)[\\/]/.test(id)) return "firebase";
  if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) return "three";
  if (/[\\/]node_modules[\\/]pdfjs-dist[\\/]/.test(id)) return "pdfjs";
  if (/[\\/]node_modules[\\/]@sentry[\\/]/.test(id)) return "sentry";
  return "vendor";
}

/** Every name chunkFor hands out. A new carve-out has to be added here as well as in
 *  chunkFor, or rolldown never hears about it and the package falls to the bundler's
 *  default splitting under a generated name — chunking.test.ts holds the two together. */
export const VENDOR_CHUNKS = ["osmd", "react", "firebase", "three", "pdfjs", "sentry", "vendor"];

/**
 * The chunks a cold launch is allowed to fetch: the entry, the two vendor chunks the
 * entry imports statically, and rolldown's shared CommonJS-interop helpers. This is the
 * modulepreload list index.html is built with, and the build fails if it grows — see
 * bootChunkViolations. Growing it is sometimes right (a new eager vendor split), but it
 * is a decision about every launch, so it is taken here and not by the bundler.
 */
export const BOOT_CHUNKS = new Set(["index", "react", "vendor", "rolldown-runtime"]);

/**
 * How chunkFor's answers are handed to rolldown. Vite 8 bundles with rolldown, which
 * still accepts rollup's `manualChunks` but implements it as ONE code-splitting group
 * that also captures each matched module's dependencies. That changes two things
 * rollup never did, and both land on the boot path:
 *
 *  - A group swallows what its modules import, so "pdfjs" took Vite's preload helper
 *    with pdfjs-dist and every chunk with a dynamic import began importing the PDF
 *    engine (the failure chunkFor's last paragraph describes). Each group here is given
 *    `includeDependenciesRecursively: false`: membership is chunkFor's answer for the
 *    module id and nothing else, which is exactly what manualChunks meant under rollup.
 *
 *  - rolldown splits any module that two "entries" share into a chunk of its own, and a
 *    lazily loaded screen counts as an entry. Rollup kept a module the entry already
 *    reaches inside the entry, on the grounds that the screen can only ever load after
 *    it; rolldown's rule is that every module is a singleton chunk member, so ~20 pieces
 *    of boot code that a lazy screen also uses (accountScope, canStore, the API client…)
 *    came out as ~20 separate chunks, all modulepreloaded, each a native round trip on
 *    the capacitor:// scheme. The `$initial` tag names every module the entry reaches
 *    statically, so the last group gathers those back into one chunk — and since the
 *    entry module is itself `$initial`, that chunk IS the entry, "index", as before.
 *    Modules only a lazy screen reaches are not `$initial` and keep rolldown's default
 *    splitting, which is the same shape rollup gave them.
 */
function codeSplittingGroups() {
  const byId = (name: string) => ({
    name,
    test: (id: string) => chunkFor(id) === name,
    includeDependenciesRecursively: false,
  });
  return [
    ...VENDOR_CHUNKS.map(byId),
    {
      name: "index",
      test: (id: string) => chunkFor(id) === undefined,
      tags: ["$initial" as const],
      includeDependenciesRecursively: false,
    },
  ];
}

/** The slice of a built chunk the boot guard reads. `imports` are static edges, as
 *  file names; dynamic imports are deliberately not looked at — those are the carve-outs
 *  working as intended. */
export interface BuiltChunk {
  name: string;
  fileName: string;
  isEntry: boolean;
  imports: string[];
}

/**
 * What is wrong with a bundle's launch shape, as messages; empty when nothing is.
 *
 * Two failures are looked for, both of which a build reports as success and a phone
 * reports as a slower launch or a crash:
 *
 *  1. A chunk the entry reaches through static imports that is not in BOOT_CHUNKS.
 *     index.html modulepreloads the entry's whole static closure, so anything in it is
 *     fetched and compiled on every cold launch — that is how each carve-out chunkFor
 *     documents was undone before, silently, by a single new static edge, and how
 *     rolldown's dependency capture undid "pdfjs" on the first build after the bump.
 *
 *  2. A cycle of static imports between chunks. With membership decided per module and
 *     not per dependency, two chunks can end up importing each other; ES modules allow
 *     it, but the one evaluated second reads the first's bindings before its body has
 *     run, and a minified bundle turns that into a TDZ error at launch. The bump's first
 *     attempt produced exactly one, entry ↔ vendor, over the preload helper.
 */
export function bootChunkViolations(chunks: BuiltChunk[]): string[] {
  const byFile = new Map(chunks.map((c) => [c.fileName, c]));
  const out: string[] = [];

  const eager = new Set<BuiltChunk>();
  const stack = chunks.filter((c) => c.isEntry);
  // No entry means the walk below has nothing to start from and every check passes
  // for free. That is how a bundler change to the way it flags the entry would turn
  // the only launch-shape check in the repo into a silent no-op — so it is a
  // failure of its own, not a clean bill.
  if (stack.length === 0) out.push("no entry chunk found — the boot-path guard has nothing to check");
  while (stack.length) {
    const chunk = stack.pop()!;
    if (eager.has(chunk)) continue;
    eager.add(chunk);
    for (const file of chunk.imports) {
      const dep = byFile.get(file);
      if (dep) stack.push(dep);
    }
  }
  for (const chunk of eager) {
    if (!BOOT_CHUNKS.has(chunk.name)) {
      out.push(
        `${chunk.fileName} is on the boot path (modulepreloaded on every launch) but ` +
          `"${chunk.name}" is not a boot chunk — a static import reached it from the entry.`,
      );
    }
  }

  // Cycles: a depth-first walk that finds a chunk already on the current path. It
  // walks EVERY chunk, not only the boot closure — a static cycle between two lazy
  // chunks is legal ESM, but this app has met the TDZ failure it invites once already,
  // so the stricter rule is the intended one.
  const state = new Map<BuiltChunk, "open" | "done">();
  const visit = (chunk: BuiltChunk, path: BuiltChunk[]): void => {
    const seen = state.get(chunk);
    if (seen === "done") return;
    if (seen === "open") {
      const loop = [...path.slice(path.indexOf(chunk)), chunk].map((c) => c.fileName);
      out.push(`chunks import each other in a cycle: ${loop.join(" -> ")}`);
      return;
    }
    state.set(chunk, "open");
    for (const file of chunk.imports) {
      const dep = byFile.get(file);
      if (dep) visit(dep, [...path, chunk]);
    }
    state.set(chunk, "done");
  };
  for (const chunk of chunks) visit(chunk, []);

  return out;
}

/** Fails `vite build` when the bundle's launch shape is not the one BOOT_CHUNKS
 *  describes. The build is the only place this can be checked: the chunk graph exists
 *  nowhere before it, and CI builds after it tests. */
function guardBootChunks() {
  return {
    name: "tentacle-guard-boot-chunks",
    apply: "build" as const,
    generateBundle(_options: unknown, bundle: Record<string, { type: string } & Partial<BuiltChunk>>) {
      const chunks: BuiltChunk[] = [];
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue;
        chunks.push({
          name: item.name ?? "",
          fileName: item.fileName ?? "",
          isEntry: item.isEntry ?? false,
          imports: item.imports ?? [],
        });
      }
      const violations = bootChunkViolations(chunks);
      if (violations.length) {
        throw new Error(
          `The bundle's launch shape changed (see BOOT_CHUNKS in vite.config.ts):\n  ` +
            violations.join("\n  "),
        );
      }
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), stripCspForDevServer(), guardBootChunks()],
  build: {
    // The syntax floor is pinned because Vite moves its default every major: Vite 6
    // lowered to this list (its "modules" preset), Vite 7 raised the default to Safari
    // 16, Vite 8 to 16.4, and the app installs on iOS 15 (Capacitor's floor, and the
    // reason index.html's CSP still carries 'unsafe-eval'). Left to the default, a class
    // static block or a `#x in obj` check in some dependency ships unlowered and the app
    // fails to parse on an iOS 15 device — at launch, on every screen, with nothing in
    // CI to see it. This is exactly the list every build so far has shipped with, so the
    // emitted JS and CSS stay what was verified on the phone; `safari14` sits one notch
    // under the iOS 15 floor and can be raised to `safari15` as its own small change.
    // The desktop entries only matter for the dev server and the browser probes.
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
    // Vite 8 minifies CSS with Lightning CSS by default, and Lightning CSS rewrites as
    // well as minifies: given a rule that declares `backdrop-filter` and then its
    // `-webkit-` twin — the order styles.css uses for the glass bars — it keeps only the
    // prefixed one, on the theory that a prefixed declaration written after the standard
    // one is meant to win. Chrome and the Android WebView do not read the prefixed form,
    // so four rules (.bottom-nav, .library-select-bar, .m3-top-app-bar, .pv) lost their
    // blur on Android on the first build, with no warning. esbuild is what Vite 6 used
    // and only minifies, so the stylesheet ships byte-for-byte as before. Switching
    // minifiers is a stylesheet job — drop the hand-written prefixes and let the targets
    // add them — and belongs with the styles, not with a bundler bump.
    cssMinify: "esbuild",
    rolldownOptions: {
      output: {
        // See chunkFor and codeSplittingGroups above for why each carve-out exists.
        codeSplitting: { groups: codeSplittingGroups() },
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
