import { describe, expect, it } from "vitest";
import de from "../i18n-dict/de.ts";
import es from "../i18n-dict/es.ts";
import fr from "../i18n-dict/fr.ts";
import it_ from "../i18n-dict/it.ts";
import ja from "../i18n-dict/ja.ts";
import ko from "../i18n-dict/ko.ts";
import ru from "../i18n-dict/ru.ts";
import zh from "../i18n-dict/zh.ts";
import { fill } from "../i18n.ts";
import { spokenNoteLabel } from "./noteDetail.ts";

const DICTS: Record<string, Record<string, string>> = { de, es, fr, it: it_, ja, ko, ru, zh };

/** The translator the popup hands over: an exact-match lookup, then the fill. */
const tfFor = (dict: Record<string, string>) => (template: string, params: Record<string, string | number>) =>
  fill(dict[template] ?? template, params);

describe("spokenNoteLabel", () => {
  it("reads as a whole phrase in English", () => {
    const tf = tfFor({});
    expect(spokenNoteLabel(tf, "A4", "green")).toBe("A4 — in tune");
    expect(spokenNoteLabel(tf, "A4", "yellow")).toBe("A4 — close");
    expect(spokenNoteLabel(tf, "A4", "red")).toBe("A4 — off");
    expect(spokenNoteLabel(tf, "A4", "missing")).toBe("A4 — not detected");
  });

  it("never announces the status line's colour fragment in any locale", () => {
    // "green" in the dictionaries is the tail of "{n}/{total} green" — が緑, vertes,
    // зелёных, 绿色音符, en verde — grammar that belongs to that sentence. Spoken after a
    // note name it was a dangling particle, the wrong case, or "green notes" for one.
    for (const [loc, dict] of Object.entries(DICTS)) {
      const fragment = dict["green"];
      expect(fragment, loc).toBeTruthy();
      const spoken = spokenNoteLabel(tfFor(dict), "A4", "green");
      expect(spoken, loc).not.toContain(fragment);
      expect(spoken, loc).toMatch(/^A4 — .+/);
      // …and every locale has its own whole phrase, not the English fallback.
      expect(spoken, loc).not.toBe("A4 — in tune");
    }
  });
});
