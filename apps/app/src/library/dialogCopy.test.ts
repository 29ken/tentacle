import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { LOCALES } from "../i18n.ts";
import { libraryDialogCopy, type LibraryDialogCopy } from "./dialogCopy.ts";

/** A native dialog handed a literal: `confirm`, `alert` or `prompt`, bare or on `window`,
 *  whose first argument starts with a quote or a backtick. */
const NATIVE_DIALOG_LITERAL = /(?<![.\w])(?:window\.)?(?:confirm|alert|prompt)\(\s*["'`]/g;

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

  it("covers every native dialog in the library", () => {
    // The point of the table is that no library native dialog carries a literal. A new
    // one added without a table entry is exactly the regression this catches — and it
    // has to see ALL of them: the confirm, the alert and the prompt, with or without the
    // `window.` prefix. The first guard looked only for `window.confirm(`, and the
    // reader's own take-delete — a bare `confirm(` with a template literal, the only
    // copy of a recording on the line — sat in this very directory in English.
    const dir = new URL(".", import.meta.url).pathname;
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = `${d}${entry.name}`;
        if (entry.isDirectory()) walk(`${p}/`);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const src = readFileSync(p, "utf8");
          for (const m of src.matchAll(NATIVE_DIALOG_LITERAL)) {
            offenders.push(`${p.slice(dir.length)}: ${m[0].trim()}`);
          }
        }
      }
    };
    walk(dir);
    expect(offenders, "library dialogs still holding untranslatable literals").toEqual([]);
  });

  it("covers every native dialog in the app, not only the library's", () => {
    // The same class lived outside this directory — the practice-history wipe, the lesson
    // delete (recording and transcript), the post delete — each a native dialog with an
    // English literal the DOM translator could never see, some with a translation already
    // in every dictionary that nothing read. Those go through `tf` now; this keeps the whole
    // tree that way. `dev/` is the harness tooling and never ships.
    const src = new URL("../", import.meta.url).pathname;
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = `${d}${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== "dev") walk(`${p}/`);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          for (const m of readFileSync(p, "utf8").matchAll(NATIVE_DIALOG_LITERAL)) {
            offenders.push(`${p.slice(src.length)}: ${m[0].trim()}`);
          }
        }
      }
    };
    walk(src);
    expect(offenders, "native dialogs still holding untranslatable literals").toEqual([]);
  });

  it("the guard sees a bare confirm, an alert and a prompt, not only window.confirm", () => {
    const hits = (src: string) => [...src.matchAll(NATIVE_DIALOG_LITERAL)].length;
    expect(hits('window.confirm("Delete?")')).toBe(1);
    expect(hits("confirm(`Delete “${t}”?`)")).toBe(1);
    expect(hits('window.alert("Locked.")')).toBe(1);
    expect(hits('const name = window.prompt("Rename", doc.title);')).toBe(1);
    expect(hits("prompt('Name it')")).toBe(1);
    // Copy from the table, and a method that merely ends in the word, are not literals.
    expect(hits("window.confirm(copy().deleteScan(t))")).toBe(0);
    expect(hits('this.confirm("x")')).toBe(0);
    expect(hits('reconfirm("x")')).toBe(0);
  });
});
