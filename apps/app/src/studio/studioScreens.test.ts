import { describe, expect, it } from "vitest";
import { studioScreenKind, studioShouldListen, type StudioScreen } from "./studioScreens.ts";

const on = (extra: Partial<StudioScreen> = {}): StudioScreen => ({
  studioActive: true,
  readerOpen: false,
  tab: "karaoke",
  pushed: null,
  ...extra,
});

describe("studioScreenKind", () => {
  it("counts the studio itself, and every tool you practise on", () => {
    expect(studioScreenKind(on())).toBe("practice");
    for (const pushed of ["tuner", "metronome", "scales", "play", "bowcheck", "lessons"] as const) {
      expect(studioScreenKind(on({ pushed }))).toBe("practice");
    }
  });

  it("treats picking what to play as browsing, not practice", () => {
    expect(studioScreenKind(on({ pushed: "practiceset" }))).toBe("browse");
    expect(studioScreenKind(on({ tab: "library" }))).toBe("browse");
    expect(studioScreenKind(on({ tab: "home" }))).toBe("browse");
  });

  it("treats screens that have nothing to do with practising as away", () => {
    expect(studioScreenKind(on({ pushed: "settings" }))).toBe("away");
    expect(studioScreenKind(on({ pushed: "notifications" }))).toBe("away");
    expect(studioScreenKind(on({ pushed: "skills" }))).toBe("away");
    expect(studioScreenKind(on({ tab: "community" }))).toBe("away");
    expect(studioScreenKind(on({ tab: "account" }))).toBe("away");
  });

  it("counts sheet music wherever it was opened from — a reader is not a route", () => {
    // The bug this override exists for: the Library still reads "library" under a
    // full-screen reader, so the shell went on calling the sheet you practise
    // from a search you were still doing.
    expect(studioScreenKind(on({ tab: "library", readerOpen: true }))).toBe("practice");
    expect(studioScreenKind(on({ pushed: "practiceset", readerOpen: true }))).toBe("practice");
  });

  it("has no opinion with no session open", () => {
    expect(studioScreenKind(on({ studioActive: false, tab: "account" }))).toBe("practice");
  });
});

describe("studioShouldListen", () => {
  it("listens where practice can happen with nothing else on the mic", () => {
    expect(studioShouldListen(on())).toBe(true); // the studio lobby
    expect(studioShouldListen(on({ pushed: "metronome" }))).toBe(true);
  });

  it("keeps listening while you browse, so playing restarts the clock itself", () => {
    expect(studioShouldListen(on({ pushed: "practiceset" }))).toBe(true);
    expect(studioShouldListen(on({ tab: "library" }))).toBe(true);
  });

  it("listens under a reader, whatever tab it was opened over", () => {
    expect(studioShouldListen(on({ tab: "library", readerOpen: true }))).toBe(true);
    expect(studioShouldListen(on({ tab: "account", readerOpen: true }))).toBe(true);
  });

  it("holds no mic where nobody plays, or where a tool owns one", () => {
    expect(studioShouldListen(on({ pushed: "settings" }))).toBe(false);
    expect(studioShouldListen(on({ tab: "community" }))).toBe(false);
    // The graded tools run their own pitch engine — two mic sessions fight on iOS.
    expect(studioShouldListen(on({ pushed: "tuner" }))).toBe(false);
  });

  it("listens on the play screen between takes, so practice from the sheet counts", () => {
    // PerformStage lives here and holds no mic of its own between graded runs; the
    // monitor yields to the take's mic through useMicOwners, not through this table.
    expect(studioShouldListen(on({ pushed: "play" }))).toBe(true);
  });

  it("holds no mic with no session to time", () => {
    expect(studioShouldListen(on({ studioActive: false }))).toBe(false);
  });
});
