import { beforeEach, describe, expect, it } from "vitest";
import {
  feedStudioPitch,
  MAX_NOTE_EVENTS,
  resetStudioListener,
  setStudioListenerActiveMs,
  setStudioReferenceTone,
  takeStudioObservation,
} from "./studioListener.ts";

const A4 = 440;
/** Hz for a MIDI note offset in cents at A4=440. */
function hz(midi: number, cents = 0): number {
  return A4 * Math.pow(2, (midi - 69 + cents / 100) / 12);
}

type Obs = {
  a4: number;
  intonation: {
    n: number;
    mean_abs_cents: number;
    within_10c: number;
    within_25c: number;
    by_minute: { m: number; n: number; mean_abs_cents: number }[];
  };
  notes: { p: number; n: number }[];
  truncated_notes: boolean;
  note_histogram: Record<string, number>;
};

beforeEach(() => {
  resetStudioListener();
  takeStudioObservation(); // reset then drain -> inactive, clean slate
});

describe("studioListener", () => {
  it("ignores everything while inactive", () => {
    for (let i = 0; i < 300; i++) feedStudioPitch(A4, A4);
    expect(takeStudioObservation()).toBeNull();
  });

  it("accumulates intonation stats vs the chromatic grid", () => {
    resetStudioListener();
    for (let i = 0; i < 100; i++) feedStudioPitch(hz(69, 0), A4); // dead in tune
    for (let i = 0; i < 100; i++) feedStudioPitch(hz(69, 20), A4); // 20c sharp
    const obs = takeStudioObservation() as Obs;
    expect(obs.intonation.n).toBe(200);
    expect(obs.intonation.mean_abs_cents).toBeCloseTo(10, 0);
    expect(obs.intonation.within_10c).toBeCloseTo(0.5, 2);
    expect(obs.intonation.within_25c).toBe(1);
    expect(obs.a4).toBe(A4);
  });

  it("segments note events with a duration proxy and histogram", () => {
    resetStudioListener();
    for (let i = 0; i < 60; i++) feedStudioPitch(hz(69), A4); // A4
    for (let i = 0; i < 40; i++) feedStudioPitch(hz(71), A4); // B4
    feedStudioPitch(hz(72), A4); // one-frame glitch: below MIN_NOTE_FRAMES
    for (let i = 0; i < 30; i++) feedStudioPitch(hz(69), A4); // back to A4
    const obs = takeStudioObservation() as Obs;
    expect(obs.notes).toEqual([
      { p: 69, n: 60 },
      { p: 71, n: 40 },
      { p: 69, n: 30 },
    ]);
    expect(obs.note_histogram).toEqual({ "69": 2, "71": 1 });
    expect(obs.truncated_notes).toBe(false);
  });

  it("buckets intonation by active minutes for the fatigue curve", () => {
    resetStudioListener();
    setStudioListenerActiveMs(0);
    for (let i = 0; i < 60; i++) feedStudioPitch(hz(69, 5), A4);
    setStudioListenerActiveMs(31 * 60_000); // half an hour of playing later
    for (let i = 0; i < 60; i++) feedStudioPitch(hz(69, 15), A4);
    const obs = takeStudioObservation() as Obs;
    expect(obs.intonation.by_minute).toEqual([
      { m: 0, n: 60, mean_abs_cents: 5 },
      { m: 30, n: 60, mean_abs_cents: 15 },
    ]);
  });

  it("caps the note-event stream, keeping the newest", () => {
    resetStudioListener();
    const total = MAX_NOTE_EVENTS + 200;
    for (let e = 0; e < total; e++) {
      const midi = 60 + (e % 2); // alternate notes so each run is one event
      for (let i = 0; i < 3; i++) feedStudioPitch(hz(midi), A4);
    }
    const obs = takeStudioObservation() as Obs;
    expect(obs.notes).toHaveLength(MAX_NOTE_EVENTS);
    expect(obs.truncated_notes).toBe(true);
    // Newest kept: the last event fed is the last event stored.
    expect(obs.notes[obs.notes.length - 1].p).toBe(60 + ((total - 1) % 2));
  });

  it("ignores frames while a reference tone (drone) is playing", () => {
    resetStudioListener();
    setStudioReferenceTone(true);
    for (let i = 0; i < 300; i++) feedStudioPitch(hz(69), A4); // the app's own drone — must be ignored
    setStudioReferenceTone(false);
    expect(takeStudioObservation()).toBeNull(); // nothing counted
  });

  it("yields null (but deactivates) when there was barely any playing", () => {
    resetStudioListener();
    for (let i = 0; i < 20; i++) feedStudioPitch(hz(69), A4);
    expect(takeStudioObservation()).toBeNull();
    for (let i = 0; i < 300; i++) feedStudioPitch(hz(69), A4); // after take: ignored
    expect(takeStudioObservation()).toBeNull();
  });
});
