/**
 * The scan screens' either/or choices go through the shared segmented control.
 *
 * Both of them — the AUTO/MANUAL shutter strip over the viewfinder and the
 * Scan/Color/Photo finish picker on the flattened page — were once written by
 * hand as a `role="radiogroup"` of `role="radio"` buttons. That is half of the
 * pattern: a screen reader hears "radio button, 1 of 3" and promises the user
 * that the arrow keys walk the group, and here they did nothing, which reads as
 * a broken control rather than a plain one. ui/Segmented.tsx does the whole
 * pattern (one tab stop, arrows that move selection and focus, Home/End), so a
 * radio role written by hand under this folder is a regression: it means a
 * site slipped back to announcing what it cannot do. Counted out of the source
 * because there is no DOM harness here to press the keys in.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function screens(): string[] {
  return readdirSync(HERE)
    .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
    .map((name) => join(HERE, name));
}

/** Files carrying a radio or radiogroup role of their own, with the offending line. */
function handRolledRadios(): string[] {
  const out: string[] = [];
  for (const path of screens()) {
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, i) => {
        // Either spelling of the prop — a quoted string or a braced one — and
        // both roles: the group is as much a promise as the item.
        if (/\brole=\{?["'](radio|radiogroup)["']\}?/.test(line)) {
          out.push(`${path.slice(HERE.length)}:${i + 1}`);
        }
      });
  }
  return out;
}

describe("a scan-screen choice is a real segmented control", () => {
  it("no scan screen writes a radio role by hand", () => {
    expect(handRolledRadios()).toEqual([]);
  });

  it("and the shutter strip and the finish picker both use the shared control", () => {
    // The positive half: a site that dropped the roles by demoting its buttons to
    // plain `aria-pressed` toggles would pass the scan above while losing the
    // keyboard pattern the control was adopted for.
    for (const file of ["CameraStage.tsx", "ScanCapture.tsx"]) {
      const src = readFileSync(join(HERE, file), "utf8");
      expect(src, file).toMatch(/import \{ Segmented \} from "\.\.\/\.\.\/ui\/Segmented\.tsx"/);
      expect(src, file).toMatch(/<Segmented\b/);
    }
  });
});
