import { afterEach, describe, expect, it } from "vitest";
import { UNTITLED, askSheetName, defaultSheetName } from "./nameOnSave.ts";

/** Tests run without a DOM, so the prompt is stood up by hand: an answer to give, and the
 *  preset it was shown recorded so the "default name" half of this can be asserted too. */
let shown: string | undefined;

function withPrompt(answer: string | null, throws = false): void {
  shown = undefined;
  (globalThis as { window?: unknown }).window = {
    prompt: (_message: string, preset?: string) => {
      shown = preset;
      if (throws) throw new Error("prompt not implemented on this host");
      return answer;
    },
  };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("defaultSheetName", () => {
  it("drops the extension", () => {
    expect(defaultSheetName("Kreutzer 42.pdf")).toBe("Kreutzer 42");
    expect(defaultSheetName("bach-sonata.musicxml")).toBe("bach-sonata");
  });

  it("unwraps an IMSLP download's filing prefix and underscores", () => {
    expect(defaultSheetName("IMSLP123456-PMLP54321-Violin_I.pdf")).toBe("Violin I");
  });

  it("keeps a dotted name that has no extension to drop", () => {
    // A dotted NUMBER is part of the piece's name, not a file type.
    expect(defaultSheetName("Trio No. 1 in B flat")).toBe("Trio No. 1 in B flat");
    expect(defaultSheetName("Trio No.1")).toBe("Trio No.1");
    // …and only the LAST extension goes, so an opus number survives beside one.
    expect(defaultSheetName("Sonata Op.9.pdf")).toBe("Sonata Op.9");
  });

  it("falls back rather than returning an empty name", () => {
    expect(defaultSheetName(".pdf")).toBe(UNTITLED);
    expect(defaultSheetName("   ")).toBe(UNTITLED);
    expect(defaultSheetName("")).toBe(UNTITLED);
  });
});

describe("askSheetName", () => {
  it("presets the default and returns what was typed", () => {
    withPrompt("Recital piece");
    expect(askSheetName("Kreutzer 42")).toBe("Recital piece");
    expect(shown).toBe("Kreutzer 42");
  });

  it("trims what was typed", () => {
    withPrompt("  Recital piece  ");
    expect(askSheetName("Kreutzer 42")).toBe("Recital piece");
  });

  it("keeps the default when the prompt is dismissed — a cancel never cancels the save", () => {
    withPrompt(null);
    expect(askSheetName("Kreutzer 42")).toBe("Kreutzer 42");
  });

  it("keeps the default when the name is blanked — a document is never nameless", () => {
    withPrompt("   ");
    expect(askSheetName("Kreutzer 42")).toBe("Kreutzer 42");
  });

  it("keeps the default when the prompt throws on this host", () => {
    withPrompt(null, true);
    expect(askSheetName("Kreutzer 42")).toBe("Kreutzer 42");
  });

  it("keeps the default when there is no window at all (a headless run)", () => {
    expect(askSheetName("Kreutzer 42")).toBe("Kreutzer 42");
  });

  it("presets a fallback rather than an empty box", () => {
    withPrompt(null);
    expect(askSheetName("  ")).toBe(UNTITLED);
    expect(shown).toBe(UNTITLED);
  });
});
