import { describe, expect, it } from "vitest";
import { stagePresence } from "./stagePresence.ts";

const at = (o: Partial<Parameters<typeof stagePresence>[0]>) =>
  stagePresence({ hasSheet: true, running: false, stageOpen: false, hasReport: false, ...o });

describe("stagePresence", () => {
  it("has nothing to mount for a piece with no notation", () => {
    expect(at({ hasSheet: false, running: true, stageOpen: true })).toEqual({
      mounted: false,
      open: false,
    });
  });

  it("mounts the sheet before it is shown, so it is ready on the beat", () => {
    expect(at({})).toEqual({ mounted: true, open: false });
    expect(at({ stageOpen: true })).toEqual({ mounted: true, open: true });
  });

  it("shows the stage for the whole run, asked for or not", () => {
    expect(at({ running: true })).toEqual({ mounted: true, open: true });
  });

  it("hands the screen to the report once the take is over", () => {
    expect(at({ hasReport: true })).toEqual({ mounted: false, open: false });
  });

  it("comes back when asked for, report or not", () => {
    // After "Get full report" on a partial take or a full-tempo clear there is no Play
    // anywhere on a stageOnly screen and no tempo-coach button either; "Back to the
    // sheet" is the only way into another go, and it used to be gated on there being no
    // report — so the player had to leave the piece and open it again.
    expect(at({ hasReport: true, stageOpen: true })).toEqual({ mounted: true, open: true });
  });

  it("keeps the stage through a run even when a report arrives", () => {
    // The report belongs to the PREVIOUS take and landed mid-run. Taking the stage away
    // now would take the count-in, the metronome, Reset and "Stop & analyze" with it and
    // leave the player mid-take with no transport at all.
    expect(at({ running: true, hasReport: true })).toEqual({ mounted: true, open: true });
  });
});
