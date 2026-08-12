import { afterEach, describe, expect, it } from "vitest";
import {
  isAppSound,
  markPlaying,
  markPlayingPitched,
  msSincePlaying,
  resetAppSound,
  resetPlaying,
  setAppComplexAudio,
  setAppTone,
} from "./playingSignal.ts";

afterEach(() => {
  resetPlaying();
  resetAppSound();
});

describe("playingSignal", () => {
  it("reports Infinity before anything has played", () => {
    resetPlaying();
    expect(msSincePlaying(1000)).toBe(Infinity);
  });

  it("measures elapsed time since the last mark", () => {
    markPlaying(1000);
    expect(msSincePlaying(1000)).toBe(0);
    expect(msSincePlaying(1600)).toBe(600);
  });

  it("is monotonic — an older timestamp never moves the mark backwards", () => {
    markPlaying(2000);
    markPlaying(1500); // stale frame arriving late
    expect(msSincePlaying(2000)).toBe(0);
    expect(msSincePlaying(2300)).toBe(300);
  });

  it("never reports negative elapsed for a clock that appears to go backwards", () => {
    markPlaying(5000);
    expect(msSincePlaying(4000)).toBe(0);
  });

  it("reset clears the activity", () => {
    markPlaying(1000);
    resetPlaying();
    expect(msSincePlaying(1000)).toBe(Infinity);
  });
});

describe("playingSignal — the app hearing itself", () => {
  it("counts everything while the app is silent", () => {
    expect(isAppSound(440)).toBe(false);
    markPlayingPitched(440, 1000);
    expect(msSincePlaying(1000)).toBe(0);
  });

  it("ignores the reference drone coming back through the mic", () => {
    setAppTone(440);
    markPlayingPitched(440, 1000);
    expect(msSincePlaying(1000)).toBe(Infinity); // an idle room, correctly
  });

  it("still counts a string being tuned against that drone", () => {
    setAppTone(440);
    // A quarter-tone flat — a player working their A up to pitch.
    expect(isAppSound(440 * 2 ** (-50 / 1200))).toBe(false);
    // …and dead on it reads as the drone itself.
    expect(isAppSound(440 * 2 ** (-20 / 1200))).toBe(true);
  });

  it("does not mistake a different octave for its own tone", () => {
    setAppTone(440);
    expect(isAppSound(880)).toBe(false);
    expect(isAppSound(220)).toBe(false);
  });

  it("counts nothing while a melody preview is sounding", () => {
    setAppComplexAudio(true);
    expect(isAppSound(261)).toBe(true);
    markPlayingPitched(261, 1000);
    expect(msSincePlaying(1000)).toBe(Infinity);
  });

  it("hears the room again the moment the app stops", () => {
    setAppTone(440);
    setAppComplexAudio(true);
    setAppTone(null);
    setAppComplexAudio(false);
    markPlayingPitched(440, 1000);
    expect(msSincePlaying(1000)).toBe(0);
  });

  it("leaves the unpitched path alone — the loudness monitor still marks", () => {
    setAppComplexAudio(true);
    markPlaying(1000); // AEC's job, not this gate's (see useStudioPlayingMonitor)
    expect(msSincePlaying(1000)).toBe(0);
  });
});
