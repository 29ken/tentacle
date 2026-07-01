import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clientPointToWrapSpace,
  makeBeatLookup,
  PITCH_COLOR,
  PITCH_COLOR_CB,
  pitchColors,
  TIMING_TOL_MS,
} from "./annotate.ts";
import type { NoteResult } from "../api/client.ts";

function res(beat: number, name = "A4", grade = "green"): NoteResult {
  return {
    index: Math.round(beat * 4),
    pitch_name: name,
    target_hz: 440,
    detected_hz: 441,
    cents_off: 4,
    grade: grade as NoteResult["grade"],
    timing_ms_off: null,
    beat_start: beat,
    duration_beats: 1,
  };
}

describe("makeBeatLookup", () => {
  it("matches a result by exact beat and by tiny float drift", () => {
    const lookup = makeBeatLookup([res(0), res(1.5), res(3)]);
    expect(lookup(1.5)?.beat_start).toBe(1.5);
    expect(lookup(1.5 + 0.01)?.beat_start).toBe(1.5); // tuplet drift tolerated
    expect(lookup(0)?.beat_start).toBe(0);
  });

  it("returns null beyond the tolerance and for unmatched beats", () => {
    const lookup = makeBeatLookup([res(0), res(2)]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2.2)).toBeNull();
  });

  it("skips rests and results without a beat", () => {
    const rest = { ...res(1), pitch_name: "rest" };
    const noBeat = { ...res(2), beat_start: undefined };
    const lookup = makeBeatLookup([res(0), rest, noBeat]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2)).toBeNull();
    expect(lookup(0)).not.toBeNull();
  });

  it("annotation constants stay sane", () => {
    expect(Object.keys(PITCH_COLOR).sort()).toEqual(["green", "missing", "red", "yellow"]);
    expect(TIMING_TOL_MS).toBe(50);
  });
});

describe("clientPointToWrapSpace (arrow anchoring under ancestor transforms)", () => {
  const wrap = { offsetWidth: 800, offsetHeight: 600, scrollLeft: 0, scrollTop: 0 };

  it("is a plain offset from the wrap when no transform is active", () => {
    const rect = { left: 100, top: 50, width: 800, height: 600 };
    expect(clientPointToWrapSpace(300, 250, rect, wrap)).toEqual({ left: 200, top: 200 });
  });

  it("divides out a mid-animation ancestor scale (the page-entry spring)", () => {
    // page-in holds the page at scale(0.985); every measured client rect —
    // notehead and wrap alike — shrinks by it. The recovered layout point must
    // be what it will be once the animation lands on scale(1).
    const s = 0.985;
    const rect = { left: 100, top: 50, width: 800 * s, height: 600 * s };
    const pt = clientPointToWrapSpace(100 + 200 * s, 50 + 200 * s, rect, wrap);
    expect(pt.left).toBeCloseTo(200, 6);
    expect(pt.top).toBeCloseTo(200, 6);
  });

  it("adds the wrap's own scroll offsets so arrows ride the sheet", () => {
    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const scrolled = { ...wrap, scrollLeft: 40, scrollTop: 90 };
    expect(clientPointToWrapSpace(10, 20, rect, scrolled)).toEqual({ left: 50, top: 110 });
  });

  it("falls back to scale 1 while the wrap has no layout size yet", () => {
    const rect = { left: 0, top: 0, width: 0, height: 0 };
    const unsized = { offsetWidth: 0, offsetHeight: 0, scrollLeft: 0, scrollTop: 0 };
    expect(clientPointToWrapSpace(25, 30, rect, unsized)).toEqual({ left: 25, top: 30 });
  });
});

describe("pitchColors (colorblind-safe palette)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the default hues when html[data-cb] is absent", () => {
    expect(pitchColors()).toBe(PITCH_COLOR); // the node test env has no document
  });

  it("swaps to the Okabe–Ito palette when html[data-cb] is set", () => {
    vi.stubGlobal("document", {
      documentElement: { hasAttribute: (n: string) => n === "data-cb" },
    });
    expect(pitchColors()).toBe(PITCH_COLOR_CB);
    expect(pitchColors().green).toBe("#0072b2"); // "in tune" becomes blue
  });
});
