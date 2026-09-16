import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));

import {
  applyStudioTick,
  AWAY_AFTER_MS,
  studioTick,
  type StudioTickInput,
} from "./useStudioTicker.ts";
import { recordStudioSession } from "../api/student.ts";
import { BILL_GRACE_MS, BREAK_LIMIT_MS } from "./studioTime.ts";
import { useStudioSession } from "./useStudioSession.ts";

/** A second of a session on the screen you practise on, with something heard. */
const tick = (extra: Partial<StudioTickInput> = {}) =>
  studioTick({
    screenKind: "practice",
    absent: false,
    absentMs: 0,
    ambient: false,
    onBreak: false,
    breakManual: false,
    activityMs: 0,
    soundMs: 0,
    dtMs: 1000,
    unwatchedMs: 1000,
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

/**
 * What the ticker DOES with a verdict, driven against the real session store —
 * the half that used to live inside the interval closure of a hook and so was
 * never covered by anything.
 */
describe("applyStudioTick — what the store is told", () => {
  const store = () => useStudioSession.getState();

  beforeEach(() => {
    useStudioSession.setState({
      session: null,
      onBreak: false,
      breakManual: false,
      browsing: false,
      screenKind: "practice",
      absent: false,
      absentSince: null,
      breakSince: null,
      holding: false,
      sessionMs: 0,
      sessionIdleMs: 0,
      sessionEvents: [],
      sessionBreakMs: 0,
      breakTotals: { daily: {}, lifetimeMs: 0 },
      summary: null,
    });
  });

  it("stops the clock VISIBLY when a browse screen goes quiet after playing", () => {
    // The reported sequence, step for step: walk into the Library from the studio,
    // play a few bars so the monitor hears you (which ends the browse break and
    // starts the clock), then stop playing and spend four minutes finding a piece.
    store().enter();
    store().setScreen("browse");
    expect(store().onBreak).toBe(true); // the pause the browse bar reports

    applyStudioTick(store(), { kind: "count", billedMs: 1000, idleMs: 0, endBreak: true });
    expect(store().onBreak).toBe(false); // playing resumed the clock
    expect(store().holding).toBe(false);

    // …and now the bow goes down while the scrolling carries on. `paused` used to
    // return here having told the store nothing, so the browse bar kept its live
    // dot and "Counting — we can hear you playing" for the whole search.
    applyStudioTick(store(), { kind: "paused" });
    expect(store().holding).toBe(true);
    // The quiet is break time again, so it lands in a total instead of vanishing
    // from breakTotals AND sessionIdleMs at once — which flattered the focus score.
    expect(store().onBreak).toBe(true);
    expect(store().breakSince).not.toBeNull();
    // Still nobody's claim that the player has LEFT: no takeover, no countdown.
    expect(store().absent).toBe(false);
    expect(store().breakManual).toBe(false);
  });

  it("leaves a break that is already running on its own clock", () => {
    // The takeover is up on a practice screen: the break began when the detector
    // tripped, and a second tick must not restart its countdown.
    store().enter();
    store().setAbsent(true);
    const since = store().breakSince;
    applyStudioTick(store(), { kind: "paused" });
    expect(store().breakSince).toBe(since);
    expect(store().absent).toBe(true);
  });

  it("never touches a break the player chose", () => {
    store().enter();
    store().startBreak();
    applyStudioTick(store(), { kind: "manual" });
    expect(store().breakManual).toBe(true);
    expect(store().holding).toBe(false); // the break screen is the explanation
  });
});

describe("studioTick — an ambient session in an empty room", () => {
  const empty = { activityMs: AWAY_AFTER_MS + 1, soundMs: Infinity, absent: true };

  it("expires once the room has been empty for the whole break limit", () => {
    // The countdown that closes a deliberate session lives on the takeover, which
    // an ambient session never shows — so nothing closed one, and a scale played
    // on Monday was still an open session on Wednesday. Same clock, no screen.
    expect(tick({ ...empty, ambient: true, absentMs: BREAK_LIMIT_MS }).kind).toBe("expired");
  });

  it("is only away, not expired, while the countdown would still be running", () => {
    expect(tick({ ...empty, ambient: true, absentMs: BREAK_LIMIT_MS - 1 }).kind).toBe("away");
    // …and before the detector has called the room empty at all.
    expect(tick({ ...empty, ambient: true, absent: false, absentMs: 0 }).kind).toBe("away");
  });

  it("leaves a deliberate session to its own countdown", () => {
    expect(tick({ ...empty, ambient: false, absentMs: BREAK_LIMIT_MS * 3 }).kind).toBe("away");
  });

  it("expires after a stretch the app missed, whatever presence says on the way back", () => {
    // Normal daily use: a graded run, the phone locked a minute later, the app
    // opened again the next evening. No tick ran overnight, and coming back marks
    // presence (so a deliberate session is not met by a takeover it could not
    // have prevented) — which is exactly why the empty-room rule alone never
    // fired: every tick that saw the session saw a player who had just arrived.
    // The missed stretch is judged on its own, before presence is asked.
    const overnight = 14 * 60 * 60_000;
    expect(tick({ ambient: true, activityMs: 0, soundMs: 0, unwatchedMs: overnight }).kind).toBe(
      "expired",
    );
    // The same clock as the takeover: called empty after the away threshold, then
    // the whole break limit to count down.
    const limit = AWAY_AFTER_MS + BREAK_LIMIT_MS;
    expect(tick({ ambient: true, unwatchedMs: limit }).kind).toBe("expired");
    expect(tick({ ambient: true, unwatchedMs: limit - 1 }).kind).toBe("count");
  });

  it("expires a room already called empty once the limit has passed, even after a touch", () => {
    // Idle in the foreground long enough to be called empty, then the phone locked
    // for a while and picked back up: the countdown ran out in the background, and
    // the presence that coming back marks does not restart it. An ambient session
    // has no takeover, but it keeps the takeover's rule — only playing, or running
    // out, ends the countdown once it has started.
    const v = tick({ ambient: true, absent: true, onBreak: true, absentMs: BREAK_LIMIT_MS, soundMs: Infinity, activityMs: 0 });
    expect(v.kind).toBe("expired");
    // …while playing still ends it, right up to the limit.
    expect(tick({ ambient: true, absent: true, onBreak: true, absentMs: BREAK_LIMIT_MS - 1, soundMs: 0 })).toMatchObject({
      kind: "count",
      endBreak: true,
    });
  });

  it("never closes a deliberate session over a stretch the app missed", () => {
    // Its takeover is on screen for the player to answer; what a missed stretch
    // does to it is the takeover's own question, not this rule's.
    expect(tick({ ambient: false, unwatchedMs: 14 * 60 * 60_000 }).kind).toBe("count");
  });
});

describe("applyStudioTick — closing an ambient session", () => {
  const store = () => useStudioSession.getState();

  beforeEach(() => {
    useStudioSession.setState({
      session: null,
      onBreak: false,
      breakManual: false,
      browsing: false,
      screenKind: "practice",
      absent: false,
      absentSince: null,
      breakSince: null,
      holding: false,
      sessionMs: 0,
      sessionIdleMs: 0,
      sessionEvents: [],
      sessionBreakMs: 0,
      breakTotals: { daily: {}, lifetimeMs: 0 },
      summary: null,
    });
    vi.mocked(recordStudioSession).mockClear();
  });

  it("ends the session quietly — posted, no summary", () => {
    store().ensureAmbient();
    store().accrue(90_000);
    applyStudioTick(store(), { kind: "away" });
    expect(store().absent).toBe(true);
    applyStudioTick(store(), { kind: "expired" });
    expect(store().session).toBeNull();
    // No report: the player never opted into the studio and saw no countdown.
    expect(store().summary).toBeNull();
    // But the student model hears about one visit that ended when they left,
    // not one that spans until they next open the room.
    expect(recordStudioSession).toHaveBeenCalledTimes(1);
  });

  it("never closes a deliberate session, whose countdown is on screen", () => {
    store().enter();
    store().accrue(90_000);
    applyStudioTick(store(), { kind: "away" });
    applyStudioTick(store(), { kind: "expired" });
    expect(store().session).not.toBeNull();
    expect(recordStudioSession).not.toHaveBeenCalled();
  });
});
