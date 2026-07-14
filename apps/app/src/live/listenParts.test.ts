import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScoreTimeline } from "../api/client.ts";
import { fetchListenTimeline } from "./listenParts.ts";

// A two-part piano score, as music21 hands a grand staff back: staff 1 is the right hand
// (the part the server GRADES, and the only one Listen used to play), staff 2 the left —
// the bass that went missing. Distinct pitches per part so we can tell them apart.
const RIGHT = { index: 0, name: "Piano, staff 1" };
const LEFT = { index: 1, name: "Piano, staff 2" };

function timeline(part: number, names: string[]): ScoreTimeline {
  return {
    tempo_bpm: 60,
    beats_per_measure: 4,
    parts: [RIGHT, LEFT],
    part_index: part,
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

const getTimeline = vi.fn();
vi.mock("../api/client.ts", () => ({
  api: {
    getTimeline: (...args: unknown[]) => getTimeline(...args),
  },
}));

beforeEach(() => {
  getTimeline.mockReset();
  getTimeline.mockImplementation(async (_target: unknown, part?: number) =>
    part === 1 ? timeline(1, ["C3", "G2"]) : timeline(0, ["E5", "F5"]),
  );
});

const target = { source: "pdmx", id: "x" };
const soundingNames = (tl: { notes: { name: string; isRest: boolean }[] }) =>
  tl.notes.filter((n) => !n.isRest).map((n) => n.name);

describe("fetchListenTimeline", () => {
  it("plays the LEFT HAND too — every part merged, not just the graded one", async () => {
    const { timeline: tl } = await fetchListenTimeline(target, "Piece");
    // The regression this whole change exists to prevent: bass notes present.
    expect(soundingNames(tl)).toEqual(expect.arrayContaining(["C3", "G2"]));
    expect(soundingNames(tl)).toEqual(expect.arrayContaining(["E5", "F5"]));
  });

  it("merges parts in beat order so simultaneous notes sound together", async () => {
    const { timeline: tl } = await fetchListenTimeline(target, "Piece");
    const beats = tl.notes.map((n) => n.beatStart);
    expect([...beats]).toEqual([...beats].sort((a, b) => a - b));
  });

  it("reports every part, so a picker can list them", async () => {
    const { parts } = await fetchListenTimeline(target, "Piece");
    expect(parts).toEqual([RIGHT, LEFT]);
  });

  it("isolates a single instrument when asked (left hand only)", async () => {
    const { timeline: tl } = await fetchListenTimeline(target, "Piece", [1]);
    expect(soundingNames(tl)).toEqual(["C3", "G2"]);
  });

  it("fetches the default part once, not twice", async () => {
    await fetchListenTimeline(target, "Piece");
    const partArgs = getTimeline.mock.calls.map((c) => c[1]);
    expect(partArgs).toEqual([undefined, 1]); // part 0 reused from the first call
  });

  it("falls back to all parts rather than going silent on a bogus selection", async () => {
    const { timeline: tl } = await fetchListenTimeline(target, "Piece", [99]);
    expect(soundingNames(tl).length).toBeGreaterThan(0);
  });

  it("still works against a server that reports no parts at all", async () => {
    getTimeline.mockImplementation(async () => ({
      tempo_bpm: 60,
      notes: [
        { index: 0, pitch_name: "A4", target_hz: 440, beat_start: 0, duration_beats: 1, is_rest: false },
      ],
    }));
    const { timeline: tl, parts } = await fetchListenTimeline(target, "Piece");
    expect(soundingNames(tl)).toEqual(["A4"]);
    expect(parts).toHaveLength(1);
  });
});
