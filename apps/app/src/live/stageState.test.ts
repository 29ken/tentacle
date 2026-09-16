import { describe, expect, it } from "vitest";
import { MIC_UNAVAILABLE, idleMicNotice, stageDialogAttrs } from "./stageState.ts";

describe("stageDialogAttrs", () => {
  it("is a modal dialog only while the stage is showing", () => {
    expect(stageDialogAttrs(true)).toEqual({ role: "dialog", "aria-modal": "true", "aria-hidden": false });
  });

  it("claims no modal while mounted hidden, so Back is not held by an invisible surface", () => {
    // ui/hardwareBack asks the document for `[aria-modal="true"]` at press time, with no
    // visibility check. A hidden stage that still carried it made the shell hold every
    // press on the setup screen and ScalePractice for as long as notation was loaded.
    const hidden = stageDialogAttrs(false);
    expect(hidden["aria-modal"]).toBeUndefined();
    expect(hidden.role).toBeUndefined();
    expect(hidden["aria-hidden"]).toBe(true);
  });
});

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
