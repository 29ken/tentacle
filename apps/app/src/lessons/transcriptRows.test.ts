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

  it("clumps consecutive same-speaker utterances into one paragraph", () => {
    // 4s gap < threshold, same speaker → one paragraph, texts joined by a space.
    const rows = buildRows([seg(0, 2, "0", "Let's start"), seg(6, 8, "0", "with the scale")], 0);
    expect(rows).toEqual([
      { kind: "speech", start_s: 0, end_s: 8, text: "Let's start with the scale", speakerLabel: "Person A", speakerIndex: 0 },
    ]);
  });

  it("breaks the paragraph when a different speaker takes over", () => {
    const rows = buildRows(
      [seg(0, 2, "0", "Play it again"), seg(2, 4, "0", "from the top"), seg(4, 6, "1", "Okay")],
      6,
    );
    expect(rows).toEqual([
      { kind: "speech", start_s: 0, end_s: 4, text: "Play it again from the top", speakerLabel: "Person A", speakerIndex: 0 },
      { kind: "speech", start_s: 4, end_s: 6, text: "Okay", speakerLabel: "Person B", speakerIndex: 1 },
    ]);
  });

  it("breaks the paragraph when an instrument-playing row interrupts", () => {
    // Same speaker, but a >=PLAYING_GAP_S demonstration between the two turns.
    const rows = buildRows(
      [seg(0, 2, "0", "Listen"), seg(PLAYING_GAP_S + 2, PLAYING_GAP_S + 4, "0", "Now you")],
      0,
    );
    expect(rows.map((r) => r.kind)).toEqual(["speech", "playing", "speech"]);
    const first = rows[0];
    const second = rows[2];
    expect(first.kind === "speech" && first.text).toBe("Listen");
    expect(second.kind === "speech" && second.text).toBe("Now you");
  });

  it("heals a pre-fix transcript where speaker 0 was collapsed to empty", () => {
    // Saved before the server kept Gladia's speaker 0: ids are {"", "1"} — ""
    // IS speaker 0, so both people get a label (order of first appearance).
    const rows = buildRows([seg(0, 2, ""), seg(2, 4, "1"), seg(4, 6, "")], 6);
    expect(rows.map((r) => (r.kind === "speech" ? r.speakerLabel : r.kind))).toEqual([
      "Person A",
      "Person B",
      "Person A",
    ]);
  });

  it("does NOT relabel unattributed utterances in a post-fix transcript", () => {
    // Id "0" present ⇒ the transcript is post-fix, so "" really means
    // "not attributed to anyone" and must stay unlabeled.
    const rows = buildRows([seg(0, 2, "0"), seg(2, 4, ""), seg(4, 6, "1")], 6);
    expect(rows.map((r) => (r.kind === "speech" ? r.speakerLabel : r.kind))).toEqual([
      "Person A",
      "",
      "Person B",
    ]);
  });

  it("survives out-of-order end times without a negative-length playing row", () => {
    // Second segment nested inside the first (bad provider data): cursor keeps
    // the furthest end, so no playing row is fabricated inside covered time.
    const rows = buildRows([seg(0, 20, "0"), seg(5, 7, "1"), seg(22, 24, "0")], 24);
    expect(rows.map((r) => r.kind)).toEqual(["speech", "speech", "speech"]);
  });
});
