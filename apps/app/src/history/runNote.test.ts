import { describe, expect, it } from "vitest";

import type { NoteResult, ReportAnalysis } from "../api/client.ts";
import { runId, type PracticeRun } from "../state/history.ts";
import { measureRange, stubNote } from "./runNote.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? "2026-07-19T10:00:00.000Z";
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 84;
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 12, yellow: 3, red: 0, missing: 0 },
    ...over,
  };
}

function note(over: Partial<NoteResult> = {}): NoteResult {
  return {
    index: 0,
    pitch_name: "A4",
    target_hz: 440,
    detected_hz: 440,
    cents_off: 0,
    grade: "green",
    timing_ms_off: 0,
    ...over,
  };
}

describe("measureRange", () => {
  it("spans the take's lowest and highest printed measure", () => {
    const r = run({
      detail: {
        notes: [note({ measure: 14 }), note({ measure: 12 }), note({ measure: 16 })],
      },
    });
    expect(measureRange(r)).toEqual([12, 16]);
  });

  it("ignores notes with no measure number (older servers sent none)", () => {
    const r = run({ detail: { notes: [note({ measure: null }), note({ measure: 5 })] } });
    expect(measureRange(r)).toEqual([5, 5]);
  });

  it("is null when nothing carries a measure, or there is no detail at all", () => {
    expect(measureRange(run({ detail: { notes: [note()] } }))).toBeNull();
    expect(measureRange(run())).toBeNull();
  });

  it("keeps a pickup bar (measure 0) rather than treating it as missing", () => {
    const r = run({ detail: { notes: [note({ measure: 0 }), note({ measure: 3 })] } });
    expect(measureRange(r)).toEqual([0, 3]);
  });
});

describe("stubNote", () => {
  it("prefills bars, tempo, score and grade tally", () => {
    const r = run({
      bpm: 80,
      title: "Bach Partita",
      detail: { notes: [note({ measure: 12 }), note({ measure: 16 })] },
    });
    expect(stubNote(r)).toBe(
      "Worked m12–16 of Bach Partita at 80 bpm, scored 84, 12 clean, 3 shaky, intonation 0¢",
    );
  });

  it("shows the intonation movement against the previous take", () => {
    const prev = run({
      date: "2026-07-18T10:00:00.000Z",
      detail: { notes: [note({ cents_off: 6 })] },
    });
    const r = run({ detail: { notes: [note({ cents_off: 2 })] } });
    expect(stubNote(r, prev)).toContain("intonation +6¢ → +2¢");
  });

  it("states a single reading when there is no previous take to compare", () => {
    const r = run({ detail: { notes: [note({ cents_off: -4 })] } });
    expect(stubNote(r)).toContain("intonation -4¢");
    expect(stubNote(r)).not.toContain("→");
  });

  it("does not dress up an unchanged lean as movement", () => {
    // Same rounded reading twice is noise, not a finding — say it once.
    const prev = run({ detail: { notes: [note({ cents_off: 2.1 })] } });
    const r = run({ detail: { notes: [note({ cents_off: 2.4 })] } });
    expect(stubNote(r, prev)).toContain("intonation +2¢");
    expect(stubNote(r, prev)).not.toContain("→");
  });

  it("names one measure, not a range, when the take sat on one bar", () => {
    const r = run({ detail: { notes: [note({ measure: 7 })] } });
    expect(stubNote(r)).toContain("Worked m7 of Minuet in G");
  });

  it("claims no bar range when the run kept no detail", () => {
    expect(stubNote(run({ bpm: 60 }))).toBe("Worked Minuet in G at 60 bpm, scored 84, 12 clean, 3 shaky");
  });

  it("omits empty grade buckets and a missing tempo", () => {
    const r = run({ grades: { green: 9, yellow: 0, red: 0, missing: 0 } });
    expect(stubNote(r)).toBe("Worked Minuet in G, scored 84, 9 clean");
  });

  it("prefers the server's take-level tendency over averaging the notes", () => {
    const r = run({
      detail: {
        notes: [note({ cents_off: 40 })], // ignored in favour of the analysis
        analysis: { pitch_tendency_cents: 3 } as unknown as ReportAnalysis,
      },
    });
    expect(stubNote(r)).toContain("intonation +3¢");
  });
});
