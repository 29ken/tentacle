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
import { chunkFor } from "../vite.config.ts";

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
});
