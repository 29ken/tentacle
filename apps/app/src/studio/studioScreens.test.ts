import { describe, expect, it } from "vitest";
import { studioIsBrowsing, studioShouldListen } from "./studioScreens.ts";

describe("studioIsBrowsing", () => {
  it("stops the clock on a screen you pick a piece on", () => {
    expect(studioIsBrowsing({ studioActive: true, readerOpen: false, onBrowseScreen: true })).toBe(
      true,
    );
  });

  it("does nothing without a session", () => {
    expect(studioIsBrowsing({ studioActive: false, readerOpen: false, onBrowseScreen: true })).toBe(
      false,
    );
  });

  // The bug: a reader is not a route change, so the shell still read "Library"
  // while sheet music filled the screen — and held the clock stopped, for a scan
  // and for an engraved score alike.
  it("ends the browse when sheet music opens over it", () => {
    expect(studioIsBrowsing({ studioActive: true, readerOpen: true, onBrowseScreen: true })).toBe(
      false,
    );
  });

  it("goes back to browsing when the reader closes again", () => {
    expect(studioIsBrowsing({ studioActive: true, readerOpen: false, onBrowseScreen: true })).toBe(
      true,
    );
  });
});

describe("studioShouldListen", () => {
  it("listens on the lobby / browse / metronome screens", () => {
    expect(studioShouldListen({ studioActive: true, readerOpen: false, onMicFreeScreen: true })).toBe(
      true,
    );
  });

  // The other half of the same bug: a sheet opened from the Library tab was not
  // browsing, but held no mic either, so the idle detector paused the clock 60s
  // in however hard the player was playing.
  it("listens under a reader wherever it was opened from", () => {
    expect(studioShouldListen({ studioActive: true, readerOpen: true, onMicFreeScreen: false })).toBe(
      true,
    );
  });

  it("stays off on a screen that owns its own mic", () => {
    expect(
      studioShouldListen({ studioActive: true, readerOpen: false, onMicFreeScreen: false }),
    ).toBe(false);
  });

  it("holds no mic without a session", () => {
    expect(studioShouldListen({ studioActive: false, readerOpen: true, onMicFreeScreen: true })).toBe(
      false,
    );
  });
});
