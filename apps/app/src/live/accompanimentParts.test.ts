import { describe, expect, it, vi } from "vitest";
import type { ScorePart, ScoreTimeline } from "../api/client.ts";
import {
  accompanimentPartIndexes,
  budgetVoices,
  defaultPlayPart,
  fetchAccompaniment,
  voiceSpansFor,
  type VoiceSpan,
} from "./accompanimentParts.ts";
import { timelineFromNotes, type PlayTimeline } from "./timeline.ts";

// A violin + piano duo, as the server reports it: two parts, the violin the default
// soloist. Distinct pitches per part so a merged accompaniment is identifiable.
const VIOLIN: ScorePart = { index: 0, name: "Violin" };
const PIANO: ScorePart = { index: 1, name: "Piano" };

function timeline(names: string[]): ScoreTimeline {
  return {
    tempo_bpm: 96,
    beats_per_measure: 4,
    parts: [VIOLIN, PIANO],
    part_index: 0,
    notes: names.map((pitch_name, i) => ({
      index: i,
      pitch_name,
      target_hz: 440,
      beat_start: i,
      duration_beats: 1,
      is_rest: false,
    })),
  };
}

const soundingNames = (tl: PlayTimeline) => tl.notes.filter((n) => !n.isRest).map((n) => n.name);

describe("defaultPlayPart", () => {
  it("uses the server's part_index when it names a real part", () => {
    expect(defaultPlayPart([VIOLIN, PIANO], 1)).toBe(1);
    expect(defaultPlayPart([VIOLIN, PIANO], 0)).toBe(0);
  });
  it("falls back to the first part when part_index is missing or out of range", () => {
    expect(defaultPlayPart([VIOLIN, PIANO], undefined)).toBe(0);
    expect(defaultPlayPart([VIOLIN, PIANO], 9)).toBe(0);
  });
  it("is 0 when the piece reports no parts at all", () => {
    expect(defaultPlayPart([], undefined)).toBe(0);
  });
});

describe("accompanimentPartIndexes", () => {
  it("is every part except the one the player plays", () => {
    expect(accompanimentPartIndexes([VIOLIN, PIANO], 0)).toEqual([1]);
    expect(accompanimentPartIndexes([VIOLIN, PIANO], 1)).toEqual([0]);
  });
  it("keeps all the OTHER parts of a 3-part piece", () => {
    const parts = [VIOLIN, PIANO, { index: 2, name: "Cello" }];
    expect(accompanimentPartIndexes(parts, 1)).toEqual([0, 2]);
  });
  it("is empty for a single-part piece (nothing to accompany with)", () => {
    expect(accompanimentPartIndexes([VIOLIN], 0)).toEqual([]);
    expect(accompanimentPartIndexes([], 0)).toEqual([]);
  });
});

describe("budgetVoices", () => {
  const span = (start: number, end: number, voices: number): VoiceSpan => ({ start, end, voices });

  it("keeps every note when nothing exceeds the cap", () => {
    expect(budgetVoices([span(0, 1, 1), span(1, 2, 1)], 4)).toEqual([true, true]);
  });

  it("drops the overlaps that would push past the simultaneous-voice cap", () => {
    // Three notes all sounding 0–2 at a cap of 2: the third can't fit.
    const keep = budgetVoices([span(0, 2, 1), span(0, 2, 1), span(0, 2, 1)], 2);
    expect(keep).toEqual([true, true, false]);
  });

  it("frees the budget again once earlier notes end", () => {
    // A,B fill the cap over 0–2; C starts at 2 (after they end) so it fits.
    const keep = budgetVoices([span(0, 2, 1), span(0, 2, 1), span(2, 4, 1)], 2);
    expect(keep).toEqual([true, true, true]);
  });

  it("never drops a note when nothing else is sounding, even a chord over the cap", () => {
    // A lone 5-note chord at a cap of 2 still sounds rather than falling silent.
    expect(budgetVoices([span(0, 1, 5)], 2)).toEqual([true]);
  });

  it("counts a chord's pitches against the cap", () => {
    // A 2-voice chord fills a cap of 2, so a single note overlapping it is dropped.
    const keep = budgetVoices([span(0, 2, 2), span(0, 2, 1)], 2);
    expect(keep).toEqual([true, false]);
  });

  it("returns keeps aligned to the input order, not start order", () => {
    // Later-listed note starts first; the cap-1 budget keeps only the earliest start.
    const keep = budgetVoices([span(1, 2, 1), span(0, 3, 1)], 1);
    expect(keep).toEqual([false, true]);
  });

  it("is empty for no notes", () => {
    expect(budgetVoices([], 4)).toEqual([]);
  });
});

describe("voiceSpansFor", () => {
  it("maps each sounding note to its beats and voice count, skipping rests", () => {
    const tl = timelineFromNotes("t", 96, [
      { index: 0, pitch_name: "G4", target_hz: 392, beat_start: 0, duration_beats: 1, is_rest: false },
      { index: 1, pitch_name: "rest", target_hz: 0, beat_start: 1, duration_beats: 1, is_rest: true },
      {
        index: 2,
        pitch_name: "C4",
        target_hz: 261.6,
        beat_start: 2,
        duration_beats: 2,
        is_rest: false,
        chord_names: ["C4", "E4"],
        chord_hzs: [261.6, 329.6],
      },
    ]);
    const spans = voiceSpansFor(tl, 440);
    expect(spans.map((s) => s.note)).toEqual([0, 2]); // the rest is skipped
    expect(spans[0].span).toEqual({ start: 0, end: 1, voices: 1 });
    expect(spans[1].span).toEqual({ start: 2, end: 4, voices: 2 }); // the double stop = 2 voices
  });
});

describe("fetchAccompaniment", () => {
  it("fetches every OTHER part, tags its instrument, and merges into one timeline", async () => {
    const fetch = vi.fn(async (part?: number) =>
      part === 1 ? timeline(["C3", "G2"]) : timeline(["G4", "A4"]),
    );
    const tl = await fetchAccompaniment(fetch, [VIOLIN, PIANO], 0, "Duo");
    expect(tl).not.toBeNull();
    // The player plays the violin (part 0); the accompaniment is the piano (part 1).
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(1);
    expect(soundingNames(tl!)).toEqual(expect.arrayContaining(["C3", "G2"]));
    // Tagged so the engine sounds the piano part with a piano voice.
    expect(tl!.notes.every((n) => n.instrument === "piano")).toBe(true);
  });

  it("accompanies with the VIOLIN when the player plays the piano part", async () => {
    const fetch = vi.fn(async (part?: number) =>
      part === 0 ? timeline(["G4", "A4"]) : timeline(["C3", "G2"]),
    );
    const tl = await fetchAccompaniment(fetch, [VIOLIN, PIANO], 1, "Duo");
    expect(fetch).toHaveBeenCalledWith(0);
    expect(soundingNames(tl!)).toEqual(expect.arrayContaining(["G4", "A4"]));
    expect(tl!.notes.every((n) => n.instrument === "violin")).toBe(true);
  });

  it("returns null for a single-part piece (no other parts to sound)", async () => {
    const fetch = vi.fn(async () => timeline(["G4"]));
    expect(await fetchAccompaniment(fetch, [VIOLIN], 0, "Solo")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns null when the only other part is all rests", async () => {
    const restsOnly: ScoreTimeline = {
      tempo_bpm: 96,
      parts: [VIOLIN, PIANO],
      part_index: 0,
      notes: [{ index: 0, pitch_name: "rest", target_hz: 0, beat_start: 0, duration_beats: 4, is_rest: true }],
    };
    const fetch = vi.fn(async () => restsOnly);
    expect(await fetchAccompaniment(fetch, [VIOLIN, PIANO], 0, "Duo")).toBeNull();
  });
});
