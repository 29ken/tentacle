import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { LOCALES } from "../i18n.ts";
import { libraryDialogCopy, type LibraryDialogCopy } from "./dialogCopy.ts";

/** Every field, exercised — functions get plausible arguments so a missing entry
 *  surfaces as undefined rather than as a silently absent key. */
function render(c: LibraryDialogCopy): string[] {
  return [
    c.countFolders(1),
    c.countFolders(3),
    c.countDocs(1),
    c.countDocs(3),
    c.join(["a", "b"]),
    c.deleteSelection("x", true),
    c.deleteSelection("x", false),
    c.deleteFolder("Bach"),
    c.deleteScan("Bach"),
    c.deleteImport("Bach"),
    c.deleteGenerated("Bach"),
    c.removeFromLibrary("Bach"),
    c.sizeChangeMovesMarks,
    c.sizeChangeResetsPageTurns,
    c.lockSizeToAnnotate("L"),
    c.largeScoreFullscreen,
  ];
}

describe("library confirmation copy", () => {
  it("has every line in every language the app ships", () => {
    for (const { code } of LOCALES) {
      const lines = render(libraryDialogCopy(code));
      for (const [i, line] of lines.entries()) {
        expect(typeof line, `${code} line ${i}`).toBe("string");
        expect(line.trim().length, `${code} line ${i}`).toBeGreaterThan(0);
      }
    }
  });

  it("says something different from English in every other language", () => {
    // Catches the copy-paste that leaves a locale on the English string — which
    // would pass the coverage test above while shipping English to that student.
    const en = render(libraryDialogCopy("en"));
    for (const { code } of LOCALES) {
      if (code === "en") continue;
      const other = render(libraryDialogCopy(code));
      const identical = other.filter((line, i) => line === en[i]);
      // A count line CAN legitimately coincide (e.g. "3 Ordner" vs "3 folders" cannot,
      // but a bare number could), so allow a couple rather than demanding all differ.
      expect(identical.length, `${code} reuses English: ${identical.join(" | ")}`).toBeLessThan(3);
    }
  });

  it("covers every native confirmation in the library", () => {
    // The point of the table is that no library window.confirm carries a literal.
    // A new one added without a table entry is exactly the regression this catches.
    const dir = new URL(".", import.meta.url).pathname;
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = `${d}${entry.name}`;
        if (entry.isDirectory()) walk(`${p}/`);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const src = readFileSync(p, "utf8");
          // A confirm whose argument starts with a quote or a backtick is a literal.
          const re = /window\.confirm\(\s*["'`]/g;
          if (re.test(src)) offenders.push(p.slice(dir.length));
        }
      }
    };
    walk(dir);
    expect(offenders, "library confirmations still holding untranslatable literals").toEqual([]);
  });
});
