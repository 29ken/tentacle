import { describe, expect, it } from "vitest";
import { MIC_UNAVAILABLE, idleMicNotice } from "./stageState.ts";

describe("idleMicNotice", () => {
  it("names a mic that would not open, once the run has fallen back to idle", () => {
    // useLiveScore.start aborts the run and leaves the reason in `error`; the stage is
    // the only surface on screen, so it is the stage that has to say so.
    expect(idleMicNotice({ phase: "idle", error: "NotAllowedError: denied" })).toBe(MIC_UNAVAILABLE);
  });

  it("says nothing while nothing has gone wrong", () => {
    expect(idleMicNotice({ phase: "idle", error: null })).toBeNull();
    expect(idleMicNotice({ phase: "done", error: null })).toBeNull();
  });

  it("never contradicts a run that is sounding", () => {
    // A stale reason from an earlier attempt must not sit under a live metronome.
    expect(idleMicNotice({ phase: "countin", error: "stale" })).toBeNull();
    expect(idleMicNotice({ phase: "playing", error: "stale" })).toBeNull();
  });

  it("uses the tuner's phrase, so the dictionaries already carry it", () => {
    expect(MIC_UNAVAILABLE).toBe("Mic unavailable — allow microphone access in Settings");
  });
});
