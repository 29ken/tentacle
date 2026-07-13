import { describe, expect, it } from "vitest";
import { buildRows, PLAYING_GAP_S } from "./transcriptRows.ts";
import type { LessonSegment } from "../api/lessons.ts";

function seg(start: number, end: number, speaker = "", text = "…"): LessonSegment {
  return { start_s: start, end_s: end, text, language: "en", speaker };
}

describe("buildRows", () => {
  it("labels speakers Person A/B in order of first appearance, reusing labels", () => {
    const rows = buildRows([seg(0, 2, "1"), seg(2, 4, "0"), seg(4, 6, "1")], 6);
    expect(rows.map((r) => (r.kind === "speech" ? r.speakerLabel : r.kind))).toEqual([
      "Person A", // speaker "1" appeared first
      "Person B",
      "Person A",
    ]);
    const speech = rows.filter((r) => r.kind === "speech");
    expect(speech[0].kind === "speech" && speech[0].speakerIndex).toBe(0);
    expect(speech[1].kind === "speech" && speech[1].speakerIndex).toBe(1);
  });

  it("leaves the label empty when the transcript has no diarization", () => {
    const rows = buildRows([seg(0, 2, "")], 2);
    expect(rows).toEqual([
      { kind: "speech", start_s: 0, end_s: 2, text: "…", speakerLabel: "", speakerIndex: -1 },
    ]);
  });

  it("inserts playing rows for leading, middle, and trailing gaps", () => {
    const rows = buildRows(
      [seg(PLAYING_GAP_S, PLAYING_GAP_S + 2, "0"), seg(PLAYING_GAP_S * 3, PLAYING_GAP_S * 3 + 2, "0")],
      PLAYING_GAP_S * 5,
    );
    expect(rows.map((r) => r.kind)).toEqual(["playing", "speech", "playing", "speech", "playing"]);
    const leading = rows[0];
    expect(leading.kind === "playing" && leading.start_s).toBe(0);
    expect(leading.kind === "playing" && leading.end_s).toBe(PLAYING_GAP_S);
    const trailing = rows[4];
    expect(trailing.kind === "playing" && trailing.end_s).toBe(PLAYING_GAP_S * 5);
  });

  it("ignores gaps shorter than the threshold and unknown duration", () => {
    // 4s gap < threshold; durationS = 0 means "unknown" so no trailing row.
    const rows = buildRows([seg(0, 2, "0"), seg(6, 8, "0")], 0);
    expect(rows.map((r) => r.kind)).toEqual(["speech", "speech"]);
  });

  it("survives out-of-order end times without a negative-length playing row", () => {
    // Second segment nested inside the first (bad provider data): cursor keeps
    // the furthest end, so no playing row is fabricated inside covered time.
    const rows = buildRows([seg(0, 20, "0"), seg(5, 7, "1"), seg(22, 24, "0")], 24);
    expect(rows.map((r) => r.kind)).toEqual(["speech", "speech", "speech"]);
  });
});
