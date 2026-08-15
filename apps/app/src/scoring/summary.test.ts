import { describe, expect, it } from "vitest";
import type { NoteResult, PerformanceReport, ReportAnalysis } from "../api/client.ts";
import { practiceSummary } from "./summary.ts";

function note(over: Partial<NoteResult> = {}): NoteResult {
  return {
    index: 0,
    pitch_name: "A4",
    target_hz: 440,
    detected_hz: 442,
    cents_off: 8,
    grade: "green",
    timing_ms_off: null,
    beat_start: 0,
    duration_beats: 1,
    ...over,
  };
}

function report(over: Partial<PerformanceReport> = {}): PerformanceReport {
  return {
    overall_score: 80,
    pitch_score: 80,
    rhythm_score: null,
    notes: [],
    ...over,
  };
}

describe("practiceSummary", () => {
  it("stitches accuracy, tendency, steadiness, timing and weakest measure", () => {
    const notes = [
      ...Array.from({ length: 8 }, (_, i) => note({ index: i, timing_ms_off: -45 })),
      note({ index: 8, grade: "yellow", timing_ms_off: -40 }),
      note({ index: 9, grade: "red", timing_ms_off: -35 }),
    ];
    const analysis = {
      pitch_tendency_cents: 9.2,
      sharp_note_count: 7,
      flat_note_count: 2,
      steadiness_cents: 21,
      weakest_measures: [{ measure: 7, score: 55, note_count: 4 }],
    } as unknown as ReportAnalysis;
    expect(practiceSummary(report({ notes, analysis }))).toBe(
      "About 8 in 10 notes landed in tune; you lean 9¢ sharp — most misses were sharp; " +
        "sustained notes wander (±21¢); you tend to rush the beat; measure 7 cost the most.",
    );
  });

  it("says less when the take is unremarkable (mid-band metrics stay silent)", () => {
    const notes = Array.from({ length: 10 }, (_, i) => note({ index: i, timing_ms_off: 5 }));
    const analysis = {
      pitch_tendency_cents: 1.1,
      sharp_note_count: 3,
      flat_note_count: 2,
      steadiness_cents: 12, // mid-band: neither praise nor complaint
      weakest_measures: [],
    } as unknown as ReportAnalysis;
    expect(practiceSummary(report({ notes, analysis }))).toBe(
      "Nearly every note landed in tune; your pitch center is balanced.",
    );
  });

  it("returns null when the take is too sparse to judge", () => {
    expect(practiceSummary(report())).toBeNull();
    expect(practiceSummary(report({ notes: [note(), note({ index: 1 })] }))).toBeNull();
  });

  it("swaps ¢ figures for lesson-one words under plainWords (Beginner strictness)", () => {
    const notes = [
      ...Array.from({ length: 8 }, (_, i) => note({ index: i, timing_ms_off: -45 })),
      note({ index: 8, grade: "yellow", timing_ms_off: -40 }),
      note({ index: 9, grade: "red", timing_ms_off: -35 }),
    ];
    const analysis = {
      pitch_tendency_cents: 9.2,
      sharp_note_count: 7,
      flat_note_count: 2,
      steadiness_cents: 21,
      weakest_measures: [{ measure: 7, score: 55, note_count: 4 }],
    } as unknown as ReportAnalysis;
    // Same take as the first test — only the vocabulary changes, never the verdict.
    expect(practiceSummary(report({ notes, analysis }), { plainWords: true })).toBe(
      "About 8 in 10 notes landed in tune; you lean a little sharp — most misses were sharp; " +
        "long notes wobble; you tend to rush the beat; measure 7 cost the most.",
    );
  });

  it("scales the plain-words lean from 'a little' to 'quite'", () => {
    const notes = Array.from({ length: 10 }, (_, i) => note({ index: i }));
    const analysis = {
      pitch_tendency_cents: 14,
      sharp_note_count: 4,
      flat_note_count: 3,
      steadiness_cents: 5,
      weakest_measures: [],
    } as unknown as ReportAnalysis;
    expect(practiceSummary(report({ notes, analysis }), { plainWords: true })).toBe(
      "Nearly every note landed in tune; you lean quite sharp; long notes hold steady.",
    );
  });
});
