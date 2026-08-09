import { describe, expect, it } from "vitest";
import { stageReaderMode } from "./stageReader.ts";

const URL = "https://example.test/piece.musicxml";

describe("stageReaderMode", () => {
  it("plays a piece on the reader it is READ on — the recorded choice wins", () => {
    expect(
      stageReaderMode({
        musicXmlUrl: URL,
        stored: "perPage",
        hasCustomTurns: false,
        hasPixelInk: false,
      }),
    ).toBe("perPage");
    expect(
      stageReaderMode({ musicXmlUrl: URL, stored: "single", hasCustomTurns: true, hasPixelInk: false }),
    ).toBe("single");
  });

  it("follows the library's default: hand-edited page turns open per-page", () => {
    expect(
      stageReaderMode({ musicXmlUrl: URL, stored: null, hasCustomTurns: true, hasPixelInk: false }),
    ).toBe("perPage");
    expect(
      stageReaderMode({ musicXmlUrl: URL, stored: null, hasCustomTurns: false, hasPixelInk: false }),
    ).toBe("single");
  });

  it("keeps legacy pixel ink on the engraving it was drawn on", () => {
    expect(
      stageReaderMode({ musicXmlUrl: URL, stored: null, hasCustomTurns: true, hasPixelInk: true }),
    ).toBe("single");
  });

  it("plays a generated drill on the single engraving — raw MusicXML has no document to page", () => {
    // Even if some other piece's turns were edited, raw XML is not that piece.
    expect(
      stageReaderMode({
        musicXmlUrl: URL,
        musicXml: "<score-partwise/>",
        stored: "perPage",
        hasCustomTurns: true,
        hasPixelInk: false,
      }),
    ).toBe("single");
    expect(
      stageReaderMode({ stored: "perPage", hasCustomTurns: true, hasPixelInk: false }),
    ).toBe("single");
  });
});
