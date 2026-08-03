import { describe, expect, it } from "vitest";
import { parseReaderMode, readerModeKey, resolveReaderMode } from "./readerMode.ts";

describe("parseReaderMode", () => {
  it("accepts the two modes and rejects everything else", () => {
    expect(parseReaderMode("perPage")).toBe("perPage");
    expect(parseReaderMode("single")).toBe("single");
    for (const junk of ["", "PERPAGE", "true", "1", null, undefined]) {
      expect(parseReaderMode(junk)).toBeNull();
    }
  });
});

describe("readerModeKey", () => {
  it("namespaces by score so two pieces never share a choice", () => {
    expect(readerModeKey("a")).not.toBe(readerModeKey("b"));
    expect(readerModeKey("a")).toContain("a");
  });
});

describe("resolveReaderMode", () => {
  it("uses the stored choice whenever the user has made one", () => {
    // Stored wins over BOTH other signals, in both directions — the user's choice is the answer.
    expect(
      resolveReaderMode({ stored: "single", hasCustomTurns: true, hasPixelInk: false }),
    ).toBe("single");
    expect(
      resolveReaderMode({ stored: "perPage", hasCustomTurns: false, hasPixelInk: true }),
    ).toBe("perPage");
  });

  it("opens per-page when the user has hand-edited the page turns", () => {
    expect(
      resolveReaderMode({ stored: null, hasCustomTurns: true, hasPixelInk: false }),
    ).toBe("perPage");
  });

  it("opens the single engraving on OSMD's own pagination (every page already fills)", () => {
    expect(
      resolveReaderMode({ stored: null, hasCustomTurns: false, hasPixelInk: false }),
    ).toBe("single");
  });

  it("keeps ink that predates the choice on the engraving it was drawn on", () => {
    // Custom turns would say per-page, but pixel ink with NO stored choice was necessarily drawn
    // on the single engraving — reopening elsewhere would shift drawings the user never moved.
    expect(
      resolveReaderMode({ stored: null, hasCustomTurns: true, hasPixelInk: true }),
    ).toBe("single");
  });

  it("lets a stored per-page choice keep ink drawn IN per-page", () => {
    // The mirror of the case above: once the choice is recorded, ink drawn there stays there.
    expect(
      resolveReaderMode({ stored: "perPage", hasCustomTurns: true, hasPixelInk: true }),
    ).toBe("perPage");
  });
});
