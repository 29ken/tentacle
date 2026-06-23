import { describe, expect, it } from "vitest";
import type { NoteResult } from "../api/client.ts";
import {
  describeCents,
  describeConfidence,
  describeGesture,
  describeTiming,
} from "./noteDetail.ts";

function mk(overrides: Partial<NoteResult>): NoteResult {
  return {
    index: 0,
    pitch_name: "A4",
    target_hz: 440,
    detected_hz: 440,
    cents_off: 0,
    grade: "green",
    timing_ms_off: 0,
    ...overrides,
  };
}

describe("describeCents", () => {
  it("reports sharp / flat with a sign and a verdict word", () => {
    expect(describeCents(mk({ cents_off: 22 }))).toEqual({ value: "+22¢", word: "sharp" });
    expect(describeCents(mk({ cents_off: -30 }))).toEqual({ value: "-30¢", word: "flat" });
  });
  it("calls small errors in tune (still showing the value)", () => {
    expect(describeCents(mk({ cents_off: 4 }))).toEqual({ value: "+4¢", word: "in tune" });
    expect(describeCents(mk({ cents_off: -10 }))).toEqual({ value: "-10¢", word: "in tune" });
  });
  it("returns null when nothing was detected", () => {
    expect(describeCents(mk({ detected_hz: null, cents_off: null }))).toBeNull();
  });
});

describe("describeTiming", () => {
  it("labels late (+) and early (−) past the tolerance", () => {
    expect(describeTiming(mk({ timing_ms_off: 120 }))).toBe("120 ms late");
    expect(describeTiming(mk({ timing_ms_off: -90 }))).toBe("90 ms early");
  });
  it("calls small offsets on the beat", () => {
    expect(describeTiming(mk({ timing_ms_off: 20 }))).toBe("On the beat");
  });
  it("returns null when timing was not measured", () => {
    expect(describeTiming(mk({ timing_ms_off: null }))).toBeNull();
  });
});

describe("describeConfidence", () => {
  it("renders a clamped percentage, or null when absent", () => {
    expect(describeConfidence(mk({ confidence: 0.923 }))).toBe("92%");
    expect(describeConfidence(mk({ confidence: 1.4 }))).toBe("100%");
    expect(describeConfidence(mk({}))).toBeNull();
  });
});

describe("describeGesture", () => {
  it("maps a known gesture and appends its magnitude", () => {
    expect(
      describeGesture(
        mk({ metrics: { intonation_gesture: "scoop_up", gesture_magnitude_cents: 34 } as any }),
      ),
    ).toBe("Scooped up into the note (≈34¢)");
    expect(
      describeGesture(mk({ metrics: { intonation_gesture: "land_flat_then_correct" } as any })),
    ).toBe("Landed flat, then corrected up");
  });
  it("suppresses steady / missing gestures", () => {
    expect(describeGesture(mk({ metrics: { intonation_gesture: "steady" } as any }))).toBeNull();
    expect(describeGesture(mk({}))).toBeNull();
  });
  it("humanizes an unknown gesture key as a fallback", () => {
    expect(
      describeGesture(mk({ metrics: { intonation_gesture: "some_new_thing" } as any })),
    ).toBe("Some new thing");
  });
});
