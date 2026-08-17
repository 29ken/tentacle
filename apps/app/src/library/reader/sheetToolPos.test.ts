import { describe, expect, it } from "vitest";
import {
  EDGE_PAD,
  PANEL_W,
  clampPos,
  defaultPos,
  loadPos,
  posKey,
  savePos,
  type PosStorage,
} from "./sheetToolPos.ts";

/** A storage that lives in a Map, so these run with no DOM. Mirrors `bookmarks`' injected store. */
const fakeStorage = (seed: Record<string, string> = {}) => {
  const map = new Map(Object.entries(seed));
  const storage: PosStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
  return { storage, map };
};

// A phone: the case the clamp exists for.
const PHONE = [390, 844] as const;
const WIN = [PANEL_W, 160] as const;

describe("defaultPos", () => {
  it("parks both windows against the right edge, one under the other", () => {
    const tuner = defaultPos("tuner", PHONE[0]);
    const metro = defaultPos("metronome", PHONE[0]);
    expect(tuner.x).toBe(metro.x);
    expect(tuner.x + PANEL_W).toBeLessThanOrEqual(PHONE[0]);
    expect(metro.y).toBeGreaterThan(tuner.y);
  });

  it("clears the top bar, so a window never opens under the ✕", () => {
    expect(defaultPos("tuner", PHONE[0]).y).toBeGreaterThan(96);
  });

  it("stays on screen on a display narrower than the window", () => {
    expect(defaultPos("tuner", 200).x).toBe(EDGE_PAD);
  });
});

describe("clampPos", () => {
  it("leaves a position that is already inside alone", () => {
    expect(clampPos({ x: 40, y: 300 }, ...WIN, ...PHONE)).toEqual({ x: 40, y: 300 });
  });

  it("pulls a window dragged off the left/top back to the pad", () => {
    expect(clampPos({ x: -500, y: -500 }, ...WIN, ...PHONE)).toEqual({ x: EDGE_PAD, y: EDGE_PAD });
  });

  it("pulls a window dragged off the right/bottom fully back into view", () => {
    const p = clampPos({ x: 9999, y: 9999 }, ...WIN, ...PHONE);
    expect(p).toEqual({ x: PHONE[0] - PANEL_W - EDGE_PAD, y: PHONE[1] - WIN[1] - EDGE_PAD });
    expect(p.x + PANEL_W).toBeLessThanOrEqual(PHONE[0]);
    expect(p.y + WIN[1]).toBeLessThanOrEqual(PHONE[1]);
  });

  it("re-clamps a right-parked window when the phone rotates to a shorter, wider screen", () => {
    const parked = clampPos({ x: 9999, y: 9999 }, ...WIN, 390, 844);
    const rotated = clampPos(parked, ...WIN, 844, 390);
    expect(rotated.y + WIN[1]).toBeLessThanOrEqual(390);
    expect(rotated.x).toBe(parked.x); // still inside the wider screen — no need to move sideways
  });

  it("keeps the header reachable when the window is larger than the viewport", () => {
    // Nothing can satisfy both edges here; the top-left must win, never a negative offset.
    expect(clampPos({ x: 300, y: 300 }, 400, 500, 320, 200)).toEqual({ x: EDGE_PAD, y: EDGE_PAD });
  });
});

describe("loadPos / savePos", () => {
  it("round-trips a position", () => {
    const { storage } = fakeStorage();
    savePos("metronome", { x: 12, y: 640 }, storage);
    expect(loadPos("metronome", storage)).toEqual({ x: 12, y: 640 });
  });

  it("keeps the two tools apart", () => {
    const { storage } = fakeStorage();
    savePos("tuner", { x: 1, y: 2 }, storage);
    expect(loadPos("metronome", storage)).toBeNull();
    expect(posKey("tuner")).not.toBe(posKey("metronome"));
  });

  it("falls back to null on nothing stored, junk, or a half-written pair", () => {
    const { storage } = fakeStorage({
      [posKey("tuner")]: "not json",
      [posKey("metronome")]: JSON.stringify({ x: 10 }),
    });
    expect(loadPos("tuner", storage)).toBeNull();
    expect(loadPos("metronome", storage)).toBeNull();
    expect(loadPos("tuner", fakeStorage().storage)).toBeNull();
  });

  it("rejects a non-finite coordinate rather than placing the window at NaN", () => {
    const { storage } = fakeStorage({ [posKey("tuner")]: '{"x":null,"y":3}' });
    expect(loadPos("tuner", storage)).toBeNull();
  });

  it("no-ops where storage is unavailable", () => {
    expect(() => savePos("tuner", { x: 1, y: 1 }, null)).not.toThrow();
    expect(loadPos("tuner", null)).toBeNull();
  });
});
