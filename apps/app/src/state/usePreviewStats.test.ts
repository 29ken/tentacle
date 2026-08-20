import { beforeEach, describe, expect, it } from "vitest";
import {
  GLIMMER_STOPS,
  HOUR_STOPS,
  STREAK_STOPS,
  TODAY_STOPS,
  clampGlimmers,
  stopIndex,
  usePreviewStats,
} from "./usePreviewStats.ts";
import { HOUR_MILESTONES, STREAK_MILESTONES } from "../skins/milestones.ts";
import { STAGES } from "../skins/deep/inkyStages.ts";
import { PRICES } from "../skins/deep/glimmers.ts";

beforeEach(() => usePreviewStats.getState().reset());

describe("the preview dials", () => {
  it("is off until asked for — it must never colour the real record by default", () => {
    expect(usePreviewStats.getState().on).toBe(false);
  });

  it("stops on every edition and every hours rung", () => {
    // the point of stops over a smooth range: a linear slider makes the first
    // hour — where four of the six editions live — impossible to land on
    for (const s of STAGES) expect(HOUR_STOPS, `stage ${s.id} at ${s.hours}h`).toContain(s.hours);
    for (const m of HOUR_MILESTONES) expect(HOUR_STOPS, `rung ${m.id}`).toContain(m.threshold);
  });

  it("stops on every streak rung", () => {
    for (const m of STREAK_MILESTONES) expect(STREAK_STOPS, `rung ${m.id}`).toContain(m.threshold);
  });

  it("straddles every accessory price, so locked and affordable can both be seen", () => {
    for (const price of new Set(Object.values(PRICES))) {
      expect(GLIMMER_STOPS.some((g) => g >= price), `nothing affords ${price}`).toBe(true);
      expect(GLIMMER_STOPS.some((g) => g < price), `nothing is short of ${price}`).toBe(true);
    }
  });

  it("covers a full glow charge and an empty day", () => {
    expect(TODAY_STOPS).toContain(0);
    expect(Math.max(...TODAY_STOPS)).toBeGreaterThanOrEqual(30); // glowCharge fills at 30
  });

  it("keeps every stop table ascending, so a slider never jumps backwards", () => {
    for (const stops of [HOUR_STOPS, STREAK_STOPS, TODAY_STOPS, GLIMMER_STOPS]) {
      for (let i = 1; i < stops.length; i++) expect(stops[i]).toBeGreaterThan(stops[i - 1]);
    }
  });

  it("snaps a value to its nearest stop", () => {
    expect(stopIndex(HOUR_STOPS, 0)).toBe(0);
    expect(HOUR_STOPS[stopIndex(HOUR_STOPS, 60)]).toBe(60);
    expect(HOUR_STOPS[stopIndex(HOUR_STOPS, 58)]).toBe(60);
    expect(HOUR_STOPS[stopIndex(HOUR_STOPS, 99999)]).toBe(HOUR_STOPS[HOUR_STOPS.length - 1]);
  });

  it("remembers a dial and puts everything back on reset", () => {
    usePreviewStats.getState().set({ on: true, hours: 250 });
    expect(usePreviewStats.getState().hours).toBe(250);
    expect(usePreviewStats.getState().on).toBe(true);
    usePreviewStats.getState().reset();
    expect(usePreviewStats.getState().on).toBe(false);
    expect(usePreviewStats.getState().hours).not.toBe(250);
  });
});

describe("the purse dial", () => {
  it("is off until asked for, and off separately from the record", () => {
    expect(usePreviewStats.getState().walletOn).toBe(false);
    // the whole point of the second switch: faking the record must not quietly
    // hand out money, or the shop can only ever be seen on a fake player
    usePreviewStats.getState().set({ on: true });
    expect(usePreviewStats.getState().walletOn).toBe(false);
    usePreviewStats.getState().reset();
    usePreviewStats.getState().set({ walletOn: true });
    expect(usePreviewStats.getState().on).toBe(false);
  });

  it("takes any amount typed in, not just a stop", () => {
    usePreviewStats.getState().set({ walletOn: true, glimmers: 347 });
    expect(usePreviewStats.getState().glimmers).toBe(347);
    expect(GLIMMER_STOPS).not.toContain(347); // i.e. this could only be typed
  });

  it("makes a hand-typed amount sane at the door", () => {
    expect(clampGlimmers(-5)).toBe(0);
    expect(clampGlimmers(12.6)).toBe(13);
    expect(clampGlimmers(Number.NaN)).toBe(0);
    expect(clampGlimmers(1e9)).toBe(999_999);
    usePreviewStats.getState().set({ glimmers: -40 });
    expect(usePreviewStats.getState().glimmers).toBe(0);
  });
});
