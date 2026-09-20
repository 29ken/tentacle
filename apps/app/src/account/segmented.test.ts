/**
 * The Account tab's pick-one strips come from ui/Segmented.tsx, not from
 * buttons that spell the role out by hand.
 *
 * Both strips here used to: the Overview / Stats / History rail declared
 * `role="tablist"` and History's by-piece / by-day strip `role="radio"`, and a
 * screen reader duly announced "tab, 1 of 3" — which promises that the arrow
 * keys walk the group. They did nothing, so the control read as broken rather
 * than plain. The shared control keeps the promise (roving tabindex, arrows,
 * Home/End); this scan holds the two files on it, because nothing in a passing
 * build or on the screen itself would notice a hand-rolled strip coming back.
 *
 * The lowercase-tag test is deliberate: `<Segmented role="tablist">` is the
 * component being asked for a tablist and is the fix, so only a DOM element
 * carrying the role counts. Same shape as ui/a11y.test.ts, which sees these
 * files only through a falling app-wide ceiling.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8").replace(/\s*\n\s*/g, " ");

const HAND_ROLLED = /<[a-z][\w-]*\s[^<>]*role=\{?["'](radio|radiogroup|tab|tablist)["']\}?/;

describe("the Account tab's segmented strips answer the arrow keys", () => {
  it.each(["AccountView.tsx", "HistoryPanel.tsx"])("%s writes none by hand", (file) => {
    const src = read(file);
    // Booleans, not the source: a failing match would otherwise print the whole
    // file and bury which of the two promises broke.
    expect(HAND_ROLLED.test(src), `${file} still carries a hand-rolled role`).toBe(false);
    expect(src.includes("<Segmented"), `${file} no longer renders <Segmented>`).toBe(true);
  });
});
