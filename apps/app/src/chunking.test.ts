/**
 * The bundle's manual chunking (vite.config.ts).
 *
 * A package rides the catch-all "vendor" chunk unless it is named there, and "vendor" is
 * modulepreloaded by index.html — so a dependency that is only ever reached through
 * `await import()` is still fetched and compiled on every cold launch unless it also has
 * a carve-out. That failure is silent in the worst way: the dynamic import still works,
 * the app still boots, it just boots slower, and nothing in typecheck, lint or the rest
 * of the suite ever looks at chunk membership. These pin the carve-outs that were paid
 * for, so deleting one has to be a decision rather than an accident.
 */
import { describe, expect, it } from "vitest";
import { BOOT_CHUNKS, VENDOR_CHUNKS, bootChunkViolations, chunkFor, type BuiltChunk } from "../vite.config.ts";

/** A module id in the shape rollup hands over: an absolute path into node_modules. */
const dep = (path: string) => `/Users/x/tentacles/node_modules/${path}`;

describe("chunkFor", () => {
  it("leaves app code in the entry", () => {
    expect(chunkFor("/Users/x/tentacles/apps/app/src/App.tsx")).toBeUndefined();
  });

  it("gives the heavy, rarely-needed dependencies a chunk of their own", () => {
    // Each of these is hundreds of kB reached from a screen most launches never open.
    // pdf.js is the largest of them and the last to be carved out.
    expect(chunkFor(dep("pdfjs-dist/build/pdf.mjs"))).toBe("pdfjs");
    expect(chunkFor(dep("firebase/auth/dist/esm/index.esm.js"))).toBe("firebase");
    expect(chunkFor(dep("@firebase/auth/dist/esm2017/index.js"))).toBe("firebase");
    expect(chunkFor(dep("three/build/three.module.js"))).toBe("three");
    expect(chunkFor(dep("opensheetmusicdisplay/build/opensheetmusicdisplay.min.js"))).toBe(
      "osmd",
    );
  });

  it("keeps the crash reporter out of the boot preload", () => {
    // boot/sentry.ts reaches the SDK only through `await import()`, and today the DSN is
    // unset so the import is dead code and dist carries no Sentry at all — which is why
    // nothing would notice the carve-out missing until a DSN is set and every cold
    // launch starts parsing the whole @sentry graph out of "vendor". All three packages
    // in that graph are scoped, so the scope is what is named.
    expect(chunkFor(dep("@sentry/react/build/esm/index.js"))).toBe("sentry");
    expect(chunkFor(dep("@sentry/browser/build/npm/esm/index.js"))).toBe("sentry");
    expect(chunkFor(dep("@sentry/core/build/esm/index.js"))).toBe("sentry");
  });

  it("splits React core so an app change does not bust its cache", () => {
    expect(chunkFor(dep("react/index.js"))).toBe("react");
    expect(chunkFor(dep("react-dom/client.js"))).toBe("react");
    expect(chunkFor(dep("scheduler/index.js"))).toBe("react");
  });

  it("does not sweep in look-alike packages by name", () => {
    // The path-boundary match is what keeps three-stdlib (and a future react-* helper)
    // out of a chunk that is meant to hold exactly one library.
    expect(chunkFor(dep("three-stdlib/index.js"))).toBe("vendor");
    expect(chunkFor(dep("react-window/dist/index.js"))).toBe("vendor");
  });

  it("sends everything else to vendor", () => {
    expect(chunkFor(dep("zustand/esm/index.mjs"))).toBe("vendor");
    expect(chunkFor(dep("pitchy/dist/index.js"))).toBe("vendor");
  });

  it("only ever answers with a name rolldown is told about", () => {
    // A carve-out added to chunkFor but not to VENDOR_CHUNKS matches no group and falls
    // to the bundler's default splitting under a generated name — lazily reached, the
    // boot guard would never notice. Every answer here must be in the list.
    for (const id of [
      dep("opensheetmusicdisplay/build/opensheetmusicdisplay.min.js"),
      dep("react/index.js"),
      dep("firebase/auth/dist/esm/index.esm.js"),
      dep("three/build/three.module.js"),
      dep("pdfjs-dist/build/pdf.mjs"),
      dep("@sentry/react/build/esm/index.js"),
      dep("react-window/dist/index.js"),
      "\0vite/preload-helper.js",
    ]) {
      expect(VENDOR_CHUNKS).toContain(chunkFor(id));
    }
  });

  it("keeps the bundler's own helpers in vendor, where every chunk can reach them", () => {
    // Vite's preload helper is imported by every chunk with a dynamic import, pdfjs-dist
    // included. Left unassigned, rolldown files it with the first group whose module
    // depends on it — which put a 1 kB helper inside the 430 kB pdfjs chunk and that
    // chunk into index.html's modulepreload list. Vendor is already on the boot path and
    // imports nothing lazy, so it is the one chunk that can hold the helper for free.
    expect(chunkFor("\0vite/preload-helper.js")).toBe("vendor");
    expect(chunkFor("\0vite/modulepreload-polyfill.js")).toBe("vendor");
    expect(chunkFor("\0rolldown_dynamic_import_helper.js")).toBe("vendor");
  });
});

/** A chunk as the build hands it to the guard; `imports` are file names, not chunk names. */
const chunk = (name: string, imports: string[] = [], isEntry = false): BuiltChunk => ({
  name,
  fileName: `assets/${name}-hash.js`,
  isEntry,
  imports: imports.map((n) => `assets/${n}-hash.js`),
});

/** The launch shape the app ships: one entry, two vendor chunks, rolldown's helpers, and
 *  the lazy screens and carve-outs hanging off it through dynamic imports only. */
function shipped(): BuiltChunk[] {
  return [
    chunk("index", ["react", "vendor", "rolldown-runtime"], true),
    chunk("react", ["rolldown-runtime"]),
    chunk("vendor", ["react", "rolldown-runtime"]),
    chunk("rolldown-runtime"),
    chunk("pdfjs", ["vendor", "rolldown-runtime"]),
    chunk("firebase", ["vendor", "rolldown-runtime"]),
    chunk("three"),
    chunk("PdfReader", ["index", "react", "vendor", "pdfjs", "rolldown-runtime"]),
    chunk("Hatchery", ["index", "react", "vendor"]),
    chunk("orbScene", ["Hatchery", "three", "vendor"]),
  ];
}

describe("bootChunkViolations", () => {
  it("accepts the shipped launch shape", () => {
    expect(bootChunkViolations(shipped())).toEqual([]);
  });

  it("does not pass for free when no chunk is the entry", () => {
    // The walk starts from the entry; with none flagged there would be nothing to
    // check and the build would stay green — the one way this guard could go quiet.
    const noEntry = shipped().map((c) => ({ ...c, isEntry: false }));
    expect(bootChunkViolations(noEntry)).toEqual([
      expect.stringContaining("no entry chunk found"),
    ]);
  });

  it("names every chunk index.html may preload, and nothing lazy", () => {
    // The carve-outs exist to stay OFF this list; a name added here is a launch cost.
    for (const lazy of ["pdfjs", "firebase", "three", "sentry", "osmd"]) {
      expect(BOOT_CHUNKS.has(lazy)).toBe(false);
    }
    expect(BOOT_CHUNKS.has("index")).toBe(true);
    expect(BOOT_CHUNKS.has("vendor")).toBe(true);
  });

  it("fails when a carve-out is reached statically from the entry", () => {
    // The first Vite 8 build did exactly this: vendor imported pdfjs for the preload
    // helper, so the PDF engine was modulepreloaded on every launch while every test in
    // the suite still passed.
    const chunks = shipped().map((c) => {
      if (c.name === "vendor") return chunk("vendor", ["react", "rolldown-runtime", "pdfjs"]);
      if (c.name === "pdfjs") return chunk("pdfjs", ["rolldown-runtime"]);
      return c;
    });
    const out = bootChunkViolations(chunks);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("assets/pdfjs-hash.js");
    expect(out[0]).toContain("boot path");
  });

  it("fails when boot code is split into a chunk of its own", () => {
    // rolldown's default for a module the entry and a lazy screen share — twenty small
    // chunks, each a native round trip on the capacitor:// scheme at launch.
    const chunks = [
      ...shipped().map((c) =>
        c.name === "index" ? chunk("index", ["react", "vendor", "rolldown-runtime", "accountScope"], true) : c,
      ),
      chunk("accountScope", ["vendor"]),
    ];
    expect(bootChunkViolations(chunks)).toEqual([
      expect.stringContaining('"accountScope" is not a boot chunk'),
    ]);
  });

  it("fails on a cycle of static imports between chunks", () => {
    // Pinning the preload helper to the entry instead of vendor produced this: vendor
    // imported the entry for the helper while the entry imported vendor.
    const chunks = shipped().map((c) =>
      c.name === "vendor" ? chunk("vendor", ["react", "rolldown-runtime", "index"]) : c,
    );
    const out = bootChunkViolations(chunks);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/cycle: assets\/(index|vendor)-hash\.js -> assets\/(index|vendor)-hash\.js -> /);
  });

  it("ignores dynamic imports — they are the carve-outs working", () => {
    // The guard is handed static imports only; a lazy screen reaching pdfjs statically
    // is fine as long as the entry reaches the screen lazily.
    expect(bootChunkViolations(shipped()).some((m) => m.includes("PdfReader"))).toBe(false);
  });
});
