/**
 * When the metronome screen may drop iOS's audio session to `.ambient`. The category
 * cannot record, and inside a Studio session the loudness monitor holds a mic on this
 * very screen — the only presence signal the practice clock gets while a player is
 * playing to the click without touching the glass.
 */
import { describe, expect, it } from "vitest";
import { mayRespectSilentSwitch } from "./audioSession.ts";

describe("mayRespectSilentSwitch", () => {
  it("drops to ambient on the standalone screen, where nothing is listening", () => {
    expect(mayRespectSilentSwitch(false)).toBe(true);
  });

  it("keeps the record-capable session while a Studio session is open", () => {
    // Arriving from Home or the lobby the monitor's capture is already running, and
    // an .ambient category laid over it captures silence: the clock stops, and the
    // break takeover lands on someone playing scales to the click.
    expect(mayRespectSilentSwitch(true)).toBe(false);
  });
});
