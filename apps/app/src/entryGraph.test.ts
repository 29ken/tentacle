/**
 * What the boot entry statically reaches.
 *
 * Vite's entry chunk is the transitive closure of STATIC imports from `main.tsx`; everything
 * in it is fetched and compiled on every cold launch, the tuner included. A module that is
 * only needed by a screen most launches never open (the PDF engine, the export flattener) is
 * kept out of that closure by reaching it through `await import()` — and that carve-out is
 * undone silently the moment anyone adds a static edge back, from anywhere in the graph:
 * the dynamic import still works, the app still boots, it just boots slower, and nothing in
 * typecheck or lint looks at the graph. So the graph is walked here, the way rollup will
 * walk it, and the carve-outs that were paid for are pinned.
 *
 * The walk reads source, not a build: `import … from "./x.ts"` and `export … from "./x.ts"`
 * lines are static edges, `import("./x.ts")` is not. Relative specifiers only — a package is
 * chunked by `vite.config.ts` and pinned by `chunking.test.ts`.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname);

/** Static import/export-from specifiers in one module's source. Type-only imports are
 *  erased by the compiler and add no edge, so they are skipped. */
function staticEdges(source: string): string[] {
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+["']([^"']+)["']/gm;
  for (const m of source.matchAll(re)) out.push(m[1]);
  // A bare side-effect import (`import "./styles.css"`) is an edge too.
  for (const m of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

/** Every module the entry reaches statically, as paths relative to `src/`. */
function entryClosure(entry = "main.tsx"): Set<string> {
  const seen = new Set<string>();
  const stack = [resolve(SRC, entry)];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    let src: string;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      continue; // a non-source asset (css, svg, json) — no edges of its own
    }
    seen.add(file);
    for (const spec of staticEdges(src)) {
      if (!spec.startsWith(".")) continue;
      stack.push(resolve(dirname(file), spec));
    }
  }
  return new Set([...seen].map((f) => f.slice(SRC.length + 1)));
}

describe("the boot entry", () => {
  const reached = entryClosure();

  it("reaches the app at all", () => {
    expect(reached.has("App.tsx")).toBe(true);
    expect(reached.size).toBeGreaterThan(100);
  });

  it("does not carry the PDF engine", () => {
    // pdf.js is hundreds of kB and is needed only once a scan is opened or composed.
    expect([...reached].filter((f) => f === "library/pdfjs.ts")).toEqual([]);
  });

  it("does not carry the PDF export flattener", () => {
    // The flattener rasterises pages and writes a PDF — a share-an-arranged-scan path most
    // launches never take. It reached the entry through two light edges: the Library's
    // bulk actions wanting a page plan's crop model, and the live stage wanting the pen
    // colour. Both now come from small modules of their own.
    const heavy = [
      "library/annot/exportPdf.ts",
      "library/scan/pdfEncode.ts",
      "library/annot/inkGeom.ts",
      "library/annot/fountain.ts",
    ];
    expect([...reached].filter((f) => heavy.includes(f))).toEqual([]);
  });
});
