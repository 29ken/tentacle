/**
 * How the classroom opens the PDF reader. Two properties, both invisible at the
 * call site and both previously wrong here, and neither reachable from a unit
 * test: the client has no component harness, and what they are really about is
 * the shape of the module graph and of an `onClose` handler.
 *
 *  1. LAZILY. PdfReader is 7.5k lines and drags in the stamp palette, the page
 *     organizer and the export sheet. The Library loads it with lazy() from both
 *     of its mount sites — and a single static import anywhere else defeats both,
 *     because a static edge puts the module in whichever chunk imports it. The
 *     classroom is reachable from the app shell with no lazy boundary on the way
 *     (App -> CommunityView -> ClassroomsView -> ClassScreen -> ClassworkTab ->
 *     PartTurnIn), so a static import here landed the whole reader in the boot
 *     entry chunk, parsed and executed on every cold launch.
 *
 *  2. RELEASING THE DECODE. The reader deliberately leaves its decoded PdfDoc
 *     and page rasters in the session store when it unmounts (the store owns
 *     them), so every mount site has to hand them back — `releaseReaderDoc`, or
 *     `closeReader`. A student reading four different assignment parts otherwise
 *     held four full decodes for the life of the process, which on a phone is
 *     what gets the web view jetsam-killed and reads to them as a crash.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(e.name) && !e.name.includes(".test.")) out.push(path);
  }
  return out;
}

describe("the class part's reader", () => {
  it("is imported lazily everywhere outside the library itself", () => {
    const eager: string[] = [];
    for (const path of sources(SRC)) {
      if (path.startsWith(join(SRC, "library"))) continue; // the reader's own home
      // The dev harness (pdf-harness.html) is its own page and is not part of
      // the app's entry graph — nothing under src/ imports it.
      if (path.startsWith(join(SRC, "dev"))) continue;
      const src = readFileSync(path, "utf8");
      // A static `import { PdfReader } from ".../PdfReader.tsx"` — as opposed to
      // the dynamic `import("...PdfReader.tsx")` that lazy() takes.
      if (/^\s*import\s[^;]*from\s+["'][^"']*PdfReader\.tsx["']/m.test(src)) {
        eager.push(path.slice(SRC.length));
      }
    }
    expect(eager).toEqual([]);
  });

  it("hands its decode back when the part is closed", () => {
    const src = readFileSync(join(SRC, "classroom/PartTurnIn.tsx"), "utf8").replace(
      /\s*\n\s*/g,
      " ",
    );
    const onClose = /onClose=\{([\s\S]*?)\}\}/.exec(src);
    expect(onClose, "PartTurnIn no longer closes the reader the way this expects").not.toBeNull();
    expect(onClose![1]).toContain("releaseReaderDoc(importId)");
  });
});
