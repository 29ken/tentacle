import { describe, expect, it } from "vitest";
import { AWAY_AFTER_MS, studioTick, type StudioTickInput } from "./useStudioTicker.ts";
import { BILL_GRACE_MS } from "./studioTime.ts";

/** A second of a session on the screen you practise on, with something heard. */
const tick = (extra: Partial<StudioTickInput> = {}) =>
  studioTick({
    screenKind: "practice",
    absent: false,
    onBreak: false,
    breakManual: false,
    activityMs: 0,
    soundMs: 0,
    dtMs: 1000,
    ...extra,
  });

/** Silent to the mic, but the app is playing your take back and you're watching. */
const listeningBack = (extra: Partial<StudioTickInput> = {}) =>
  tick({ soundMs: Infinity, activityMs: 0, ...extra });

describe("studioTick — is anyone here?", () => {
  it("calls nobody away while ANY sign of the player is fresh", () => {
    expect(tick({ activityMs: AWAY_AFTER_MS - 1, soundMs: Infinity }).kind).not.toBe("away");
  });

  it("calls the room empty only when sound, touch AND playback have all stopped", () => {
    expect(tick({ activityMs: AWAY_AFTER_MS + 1, soundMs: Infinity }).kind).toBe("away");
  });

  it("does not raise a break for silence alone, however long", () => {
    // The whole bug: an hour of silence with a hand on the app is not absence.
    expect(tick({ soundMs: 60 * 60_000, activityMs: 0 }).kind).toBe("count");
  });

  it("holds a break the player chose, whatever is heard", () => {
    expect(tick({ breakManual: true, onBreak: true }).kind).toBe("manual");
  });
});

describe("studioTick — is this second practice?", () => {
  it("counts listening back to your own take, and raises nothing over it", () => {
    // Ken's report: after a karaoke run, playing the recording back stopped the
    // clock, took the screen over, and cost focus. All three came from one wrong
    // assumption — that silence at the mic means nothing is happening.
    const v = listeningBack();
    expect(v).toMatchObject({ kind: "count", billedMs: 1000, idleMs: 0 });
  });

  it("keeps counting playback for as long as it runs", () => {
    // Ten minutes into a long take, with the mic hearing nothing the whole time.
    expect(listeningBack({ dtMs: 1000 }).kind).toBe("count");
    expect(listeningBack({ activityMs: 250 }).kind).toBe("count");
  });

  it("counts silent work on a practice screen — reading, fingering, marking", () => {
    expect(tick({ soundMs: Infinity, activityMs: BILL_GRACE_MS - 1000 })).toMatchObject({
      kind: "count",
      billedMs: 1000,
    });
  });

  it("stops billing a practice screen once every sign of work is past the grace", () => {
    const v = tick({ soundMs: Infinity, activityMs: BILL_GRACE_MS + 5_000 });
    expect(v).toMatchObject({ kind: "count", billedMs: 0, idleMs: 1000 });
  });

  it("never bills a browse screen for touching — scrolling a list is not practice", () => {
    expect(tick({ screenKind: "browse", soundMs: Infinity, activityMs: 0 }).kind).toBe("paused");
    expect(tick({ screenKind: "away", soundMs: Infinity, activityMs: 0 }).kind).toBe("paused");
  });

  it("bills a browse screen the moment it hears playing, and ends the pause", () => {
    // Picking the violin back up with the piece picker still open.
    expect(tick({ screenKind: "browse", onBreak: true, soundMs: 0 })).toMatchObject({
      kind: "count",
      billedMs: 1000,
      endBreak: true,
    });
  });
});

describe("studioTick — getting out of a break", () => {
  it("ignores touching while the takeover is up: it is a dialog, taps land on it", () => {
    expect(tick({ absent: true, onBreak: true, soundMs: Infinity, activityMs: 0 }).kind).toBe(
      "paused",
    );
  });

  it("lets playing end an automatic break — the pill's 'play to resume'", () => {
    expect(tick({ absent: true, onBreak: true, soundMs: 0 })).toMatchObject({
      kind: "count",
      endBreak: true,
    });
  });

  it("caps what one tick can bank, so a throttled timer can't bank a jump", () => {
    expect(tick({ dtMs: 30_000 })).toMatchObject({ kind: "count", billedMs: 2000 });
  });
});
