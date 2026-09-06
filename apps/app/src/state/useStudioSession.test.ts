import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));

import { recordStudioSession } from "../api/student.ts";
import { accountScope } from "./accountScope.ts";
import { feedStudioPitch } from "./studioListener.ts";
import { dayKey, todayMs } from "./studioTime.ts";
import { useStudioPrefs } from "./useStudioPrefs.ts";
import { useStudioSession } from "./useStudioSession.ts";

const mockedRecord = vi.mocked(recordStudioSession);

beforeEach(() => {
  vi.clearAllMocks();
  useStudioSession.setState({
    session: null,
    onBreak: false,
    breakManual: false,
    browsing: false,
    screenKind: "practice",
    absent: false,
    absentSince: null,
    breakSince: null,
    activeTool: "",
    sessionMs: 0,
    sessionIdleMs: 0,
    sessionTools: [],
    sessionEvents: [],
    sessionBreakMs: 0,
    breakTotals: { daily: {}, lifetimeMs: 0 },
    summary: null,
  });
});

describe("useStudioSession — per-session tracking", () => {
  it("accrues active time into the current session; enter resets it", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(90_000);
    expect(useStudioSession.getState().sessionMs).toBe(90_000);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().sessionMs).toBe(0);
  });

  it("tallies unbilled quiet without ever banking it as practice", () => {
    useStudioSession.getState().enter();
    const before = useStudioSession.getState().totals.lifetimeMs;
    useStudioSession.getState().accrue(1_000, 0); // sounding
    useStudioSession.getState().accrue(0, 1_000); // quiet past the grace
    useStudioSession.getState().accrue(400, 600); // the tick the grace ran out in
    expect(useStudioSession.getState().sessionMs).toBe(1_400);
    expect(useStudioSession.getState().sessionIdleMs).toBe(1_600);
    // Only the billed half reached the day buckets — idle is a tally, not time.
    expect(useStudioSession.getState().totals.lifetimeMs - before).toBe(1_400);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().sessionIdleMs).toBe(0);
  });

  it("holds the clock when a tick bills nothing, and lets go when it bills again", () => {
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().holding).toBe(false);
    useStudioSession.getState().setHolding(true);
    expect(useStudioSession.getState().holding).toBe(true);
    // The next tick that bills anything lets go — playing is all it takes.
    useStudioSession.getState().setHolding(false);
    expect(useStudioSession.getState().holding).toBe(false);
    // Coming back from a break clears it too, so Resume can't flash a stale
    // "paused" caption over a clock that is already counting again.
    useStudioSession.getState().setHolding(true);
    useStudioSession.getState().startBreak();
    useStudioSession.getState().resume();
    expect(useStudioSession.getState().holding).toBe(false);
    // …and a fresh session never inherits it.
    useStudioSession.getState().setHolding(true);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().holding).toBe(false);
  });

  it("collects tools used during the session, once each, in first-use order", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setActiveTool("tuner");
    useStudioSession.getState().setActiveTool(""); // back to the lobby — not a tool
    useStudioSession.getState().setActiveTool("metronome");
    useStudioSession.getState().setActiveTool(""); // and a repeat visit stays deduped
    useStudioSession.getState().setActiveTool("tuner");
    expect(useStudioSession.getState().sessionTools).toEqual(["tuner", "metronome"]);
  });

  it("leave posts the finished session to the student model and resets", () => {
    useStudioSession.getState().enter();
    const startedAt = useStudioSession.getState().session!.startedAt;
    useStudioSession.getState().setActiveTool("tuner");
    useStudioSession.getState().accrue(150_000);
    useStudioSession.getState().leave();

    expect(mockedRecord).toHaveBeenCalledWith({
      startedAt,
      durationMinutes: 2.5, // 150 000 ms, rounded to one decimal
      tools: ["tuner"],
      timeline: [expect.objectContaining({ kind: "tool", detail: "tuner", active_ms: 0 })],
    });
    const s = useStudioSession.getState();
    expect(s.session).toBeNull();
    expect(s.sessionMs).toBe(0);
    expect(s.sessionTools).toEqual([]);
    expect(s.sessionEvents).toEqual([]);
  });

  it("includes the passive observation when the listener heard real playing", () => {
    useStudioSession.getState().enter(); // enter arms the listener
    for (let i = 0; i < 200; i++) feedStudioPitch(440, 440);
    useStudioSession.getState().accrue(120_000);
    useStudioSession.getState().leave();

    expect(mockedRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        observation: expect.objectContaining({
          intonation: expect.objectContaining({ n: 200, mean_abs_cents: 0 }),
        }),
      }),
    );
  });

  it("does not post sub-minute visits", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(30_000);
    useStudioSession.getState().leave();
    expect(mockedRecord).not.toHaveBeenCalled();
    expect(useStudioSession.getState().session).toBeNull();
  });
});

describe("useStudioSession — browsing (picking what to practise)", () => {
  it("stops the clock the moment a browse screen opens, not 60s later", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);

    const s = useStudioSession.getState();
    expect(s.browsing).toBe(true);
    expect(s.onBreak).toBe(true); // paused immediately — searching isn't practice
    expect(s.breakManual).toBe(false); // ...but it isn't a break the player chose
    expect(s.breakSince).toBeGreaterThan(0);
    expect(s.sessionEvents).toEqual([
      expect.objectContaining({ kind: "break_start", detail: "browsing" }),
    ]);
  });

  it("resumes on its own when the browse screen closes", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);
    useStudioSession.getState().setBrowsing(false);

    const s = useStudioSession.getState();
    expect(s).toMatchObject({ browsing: false, onBreak: false, breakSince: null });
    expect(s.sessionEvents.map((e) => e.kind)).toEqual(["break_start", "break_end"]);
  });

  it("lets playing restart the clock while the picker is still up", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);

    // What the loudness monitor's markPlaying() leads to on the next tick.
    useStudioSession.getState().setBreak(false);

    const s = useStudioSession.getState();
    expect(s.onBreak).toBe(false); // counting again...
    expect(s.browsing).toBe(true); // ...without having left the screen
  });

  it("does not double-count a break it walked in on", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBreak(true); // went quiet in the lobby first
    const since = useStudioSession.getState().breakSince;
    useStudioSession.getState().setBrowsing(true);

    const s = useStudioSession.getState();
    expect(s.breakSince).toBe(since); // away since the silence, not since the tap
    expect(s.sessionEvents.map((e) => e.kind)).toEqual(["break_start"]);
  });

  it("keeps a chosen break through a browse trip — only resume ends that", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().startBreak();
    useStudioSession.getState().setBrowsing(true);
    useStudioSession.getState().setBrowsing(false);

    expect(useStudioSession.getState()).toMatchObject({ onBreak: true, breakManual: true });
  });

  it("ignores browsing outside a session", () => {
    useStudioSession.getState().setBrowsing(true);
    expect(useStudioSession.getState()).toMatchObject({ browsing: false, onBreak: false });
  });

  it("a new session starts un-parked", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().browsing).toBe(false);
  });

  it("keeps a trip to Settings apart from a trip to the Library", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setScreen("away");

    const s = useStudioSession.getState();
    expect(s).toMatchObject({ browsing: true, onBreak: true, screenKind: "away" });
    // The focus score weighs the two the same, but the journal must still be able
    // to say which happened — it is the session's record of what the player did.
    expect(s.sessionEvents).toEqual([
      expect.objectContaining({ kind: "break_start", detail: "away" }),
    ]);
  });
});

describe("useStudioSession — absence (has the player actually left?)", () => {
  it("raises a break of its own when the room goes empty", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setAbsent(true);

    const s = useStudioSession.getState();
    expect(s).toMatchObject({ absent: true, onBreak: true, breakManual: false });
    expect(s.absentSince).toBeGreaterThan(0);
  });

  it("dates the countdown from the absence, not from an earlier screen pause", () => {
    // Ten minutes browsing then walking off is not ten minutes of walking off:
    // the five-minute countdown to closing the session starts when they GO.
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);
    const pausedAt = useStudioSession.getState().breakSince!;
    useStudioSession.setState({ breakSince: pausedAt - 600_000 }); // ...ten minutes on
    useStudioSession.getState().setAbsent(true);

    const s = useStudioSession.getState();
    expect(s.breakSince).toBe(pausedAt - 600_000); // the break is still that old...
    expect(s.absentSince).toBeGreaterThan(pausedAt - 600_000); // ...the absence isn't
    // One break, one entry: walking off mid-browse is not a second interruption.
    expect(s.sessionEvents.map((e) => e.kind)).toEqual(["break_start"]);
  });

  it("is not cleared by touching the screen — the takeover is a dialog", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setAbsent(true);
    useStudioSession.getState().setAbsent(false);

    // Still up: what dismisses it is its Resume button, or playing again.
    expect(useStudioSession.getState()).toMatchObject({ absent: true, onBreak: true });
  });

  it("clears on Resume, and on playing again", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setAbsent(true);
    useStudioSession.getState().resume();
    expect(useStudioSession.getState()).toMatchObject({ absent: false, absentSince: null });

    useStudioSession.getState().setAbsent(true);
    useStudioSession.getState().endAutoBreak(); // the ticker, on hearing a tone
    expect(useStudioSession.getState()).toMatchObject({
      absent: false,
      absentSince: null,
      onBreak: false,
    });
  });

  it("leaves a break the player chose alone", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().startBreak();
    useStudioSession.getState().endAutoBreak();
    expect(useStudioSession.getState()).toMatchObject({ onBreak: true, breakManual: true });
  });
});

describe("useStudioSession — break mode", () => {
  it("stamps when a break began and clears it on resume", () => {
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().breakSince).toBeNull();

    useStudioSession.getState().setBreak(true);
    const s = useStudioSession.getState();
    expect(s.onBreak).toBe(true);
    expect(s.breakManual).toBe(false); // the idle detector's doing
    expect(s.breakSince).toBeGreaterThan(0);

    useStudioSession.getState().resume();
    expect(useStudioSession.getState()).toMatchObject({ onBreak: false, breakSince: null });
  });

  it("holds a chosen break against the idle detector until resume", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().startBreak();
    expect(useStudioSession.getState()).toMatchObject({ onBreak: true, breakManual: true });

    // The ticker sees the player make a sound and tries to restart the clock.
    useStudioSession.getState().setBreak(false);
    expect(useStudioSession.getState().onBreak).toBe(true);

    useStudioSession.getState().resume();
    expect(useStudioSession.getState()).toMatchObject({ onBreak: false, breakManual: false });
  });

  it("taking over an idle break keeps its start time and adds no second event", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBreak(true);
    const since = useStudioSession.getState().breakSince;
    useStudioSession.getState().startBreak();

    const s = useStudioSession.getState();
    expect(s.breakManual).toBe(true);
    expect(s.breakSince).toBe(since); // away since the detector tripped, not since the tap
    expect(s.sessionEvents.map((e) => e.kind)).toEqual(["break_start"]);
  });

  it("ignores a chosen break outside a session", () => {
    useStudioSession.getState().startBreak();
    expect(useStudioSession.getState().onBreak).toBe(false);
  });
});

describe("useStudioSession — the day's break time", () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-08-08T10:00:00.000Z") }));
  afterEach(() => vi.useRealTimers());

  const breakToday = () => todayMs(useStudioSession.getState().breakTotals);

  it("banks each finished break into today's bucket", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBreak(true);
    vi.advanceTimersByTime(40_000);
    expect(breakToday()).toBe(0); // still running — the screen adds it live
    useStudioSession.getState().setBreak(false);
    expect(breakToday()).toBe(40_000);

    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(65_000);
    useStudioSession.getState().resume();
    expect(breakToday()).toBe(105_000);
  });

  it("banks a break the player was still on when they left", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(300_000);
    useStudioSession.getState().leave("break-limit");

    expect(breakToday()).toBe(300_000);
  });

  it("never banks more than one break's worth when the phone slept through it", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(8 * 3_600_000); // locked overnight, woken in the morning
    useStudioSession.getState().leave("break-limit"); // the countdown expires on the first tick

    expect(breakToday()).toBe(300_000); // the break ended at five minutes, not at dawn
    expect(useStudioSession.getState().summary!.breakMs).toBe(300_000);
  });

  it("outlives the session that took the break", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().setBreak(true);
    vi.advanceTimersByTime(50_000);
    useStudioSession.getState().setBreak(false);
    useStudioSession.getState().leave();
    expect(breakToday()).toBe(50_000);

    // A second visit adds to the day rather than starting it over.
    useStudioSession.getState().enter();
    expect(breakToday()).toBe(50_000);
    useStudioSession.getState().setBreak(true);
    vi.advanceTimersByTime(20_000);
    useStudioSession.getState().setBreak(false);
    expect(breakToday()).toBe(70_000);
  });

  it("does not count browsing as break time twice", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().setBrowsing(true);
    vi.advanceTimersByTime(30_000);
    useStudioSession.getState().setBrowsing(false);
    expect(breakToday()).toBe(30_000);
  });

  it("banks at most one break's worth from a pause nothing counts down", () => {
    useStudioSession.getState().enter();
    // Parked on the piece picker: the slim bar, never the countdown, so nothing
    // closes the session — and the device is then left until morning.
    useStudioSession.getState().setBrowsing(true);
    vi.advanceTimersByTime(9 * 3_600_000);
    useStudioSession.getState().setBrowsing(false);
    expect(breakToday()).toBe(300_000); // five minutes, not "on breaks today 9:00:00"
  });
});

describe("useStudioSession — leave summary", () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-07-29T10:00:00.000Z") }));
  afterEach(() => vi.useRealTimers());

  it("reports session, today and break time for the visit that just ended", () => {
    useStudioSession.setState({ totals: { daily: {}, lifetimeMs: 0 } });
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000); // 10 min practised
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(120_000); // 2 min away
    useStudioSession.getState().resume();
    useStudioSession.getState().accrue(300_000); // 5 more min
    vi.advanceTimersByTime(1_000);
    useStudioSession.getState().leave();

    const s = useStudioSession.getState().summary!;
    expect(s.sessionMs).toBe(900_000);
    expect(s.todayMs).toBe(900_000); // this session is all of today so far
    expect(s.breakMs).toBe(120_000);
    expect(s.wallMs).toBeGreaterThanOrEqual(900_000);
  });

  it("separates this session from the rest of today", () => {
    // An earlier session already banked 20 minutes into today's bucket.
    useStudioSession.setState({ totals: { daily: { [dayKey()]: 1_200_000 }, lifetimeMs: 1_200_000 } });
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(300_000);
    useStudioSession.getState().leave();

    const s = useStudioSession.getState().summary!;
    expect(s.sessionMs).toBe(300_000);
    expect(s.todayMs).toBe(1_500_000); // 20 + 5 min
  });

  it("counts a break still running when the player walks out", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(90_000);
    useStudioSession.getState().leave(); // straight out from the break screen

    expect(useStudioSession.getState().summary!.breakMs).toBe(90_000);
  });

  it("adds up several breaks across the session", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().setBreak(true);
    vi.advanceTimersByTime(30_000);
    useStudioSession.getState().setBreak(false);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(45_000);
    useStudioSession.getState().resume();
    useStudioSession.getState().leave();

    expect(useStudioSession.getState().summary!.breakMs).toBe(75_000);
  });

  it("says when the studio ended the session itself", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(300_000);
    useStudioSession.getState().leave("break-limit");

    expect(useStudioSession.getState().summary!.endedBy).toBe("break-limit");
  });

  it("reads a walk-out as 'left', even wired straight to a click handler", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    // Buttons hand their event to whatever they call — it is not a reason.
    (useStudioSession.getState().leave as (e: unknown) => void)({ type: "click" });

    expect(useStudioSession.getState().summary!.endedBy).toBe("left");
  });

  it("stays silent for a visit too short to be worth reporting", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(5_000);
    useStudioSession.getState().leave();
    expect(useStudioSession.getState().summary).toBeNull();
  });

  it("still reports a short visit the studio closed itself", () => {
    // Walk in, take a break straight away, walk off: barely any practice, but
    // the session ending is news — it wasn't the player's doing.
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(1_000);
    useStudioSession.getState().startBreak();
    vi.advanceTimersByTime(300_000);
    useStudioSession.getState().leave("break-limit");

    const s = useStudioSession.getState().summary!;
    expect(s.endedBy).toBe("break-limit");
    expect(s.breakMs).toBe(300_000);
  });

  it("clears on dismiss, and a new session clears a stale one", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().leave();
    expect(useStudioSession.getState().summary).not.toBeNull();

    useStudioSession.getState().dismissSummary();
    expect(useStudioSession.getState().summary).toBeNull();

    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(600_000);
    useStudioSession.getState().leave();
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().summary).toBeNull();
  });
});

describe("useStudioSession — passive session journal", () => {
  it("records tool changes and break transitions stamped with the active clock", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(60_000);
    useStudioSession.getState().setActiveTool("metronome");
    useStudioSession.getState().accrue(120_000);
    useStudioSession.getState().setBreak(true);
    useStudioSession.getState().setBreak(true); // ticker repeats are not transitions
    useStudioSession.getState().setBreak(false);

    const events = useStudioSession.getState().sessionEvents;
    expect(events.map((e) => e.kind)).toEqual(["tool", "break_start", "break_end"]);
    expect(events[0]).toMatchObject({ detail: "metronome", active_ms: 60_000 });
    expect(events[1].active_ms).toBe(180_000); // break began 3 active minutes in
    expect(events.every((e) => e.at_ms >= 0)).toBe(true);
  });

  it("journals nothing outside a session and resets on enter", () => {
    useStudioSession.getState().setBreak(true);
    useStudioSession.getState().setBreak(false);
    expect(useStudioSession.getState().sessionEvents).toEqual([]);
    useStudioSession.getState().enter();
    useStudioSession.getState().setActiveTool("tuner");
    expect(useStudioSession.getState().sessionEvents).toHaveLength(1);
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().sessionEvents).toEqual([]);
  });

  it("journals a chosen break as manual, and resume ends it", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(300_000);
    useStudioSession.getState().startBreak();
    useStudioSession.getState().resume();

    const events = useStudioSession.getState().sessionEvents;
    expect(events.map((e) => e.kind)).toEqual(["break_start", "break_end"]);
    expect(events[0]).toMatchObject({ detail: "manual", active_ms: 300_000 });
  });

  it("caps the journal at 500 events, keeping the newest", () => {
    useStudioSession.getState().enter();
    for (let i = 0; i < 300; i++) {
      useStudioSession.getState().setActiveTool("tuner");
      useStudioSession.getState().setActiveTool("metronome");
    }
    const events = useStudioSession.getState().sessionEvents;
    expect(events).toHaveLength(500);
    expect(events[499].detail).toBe("metronome"); // newest kept, oldest dropped
  });
});

describe("useStudioSession — ambient (auto-started) sessions", () => {
  beforeEach(() => {
    useStudioPrefs.setState({ autoSession: true });
  });

  it("ensureAmbient starts a private background session", () => {
    useStudioSession.getState().ensureAmbient();
    const session = useStudioSession.getState().session;
    expect(session).not.toBeNull();
    expect(session!.origin).toBe("ambient");
    expect(session!.visibility).toBe("private");
  });

  it("ensureAmbient never restarts a session that is already open", () => {
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(30_000);
    useStudioSession.getState().ensureAmbient();
    expect(useStudioSession.getState().sessionMs).toBe(30_000); // clock untouched
    expect(useStudioSession.getState().session!.origin).toBe("studio");
  });

  it("ensureAmbient is a no-op when the settings switch is off", () => {
    useStudioPrefs.setState({ autoSession: false });
    useStudioSession.getState().ensureAmbient();
    expect(useStudioSession.getState().session).toBeNull();
  });

  it("enter() opens a deliberate session; adopt() claims an ambient one", () => {
    useStudioSession.getState().enter();
    expect(useStudioSession.getState().session!.origin).toBe("studio");
    useStudioSession.getState().leave();

    useStudioSession.getState().ensureAmbient();
    useStudioSession.getState().adopt();
    expect(useStudioSession.getState().session!.origin).toBe("studio");
  });

  it("adopt() without a session is a no-op", () => {
    useStudioSession.getState().adopt();
    expect(useStudioSession.getState().session).toBeNull();
  });
});

describe("useStudioSession — a session belongs to the account that practised it", () => {
  afterEach(() => accountScope.switchTo(null));

  it("discards the live session when its account walks away", () => {
    accountScope.switchTo("ada");
    useStudioSession.getState().enter("public");
    useStudioSession.getState().accrue(20 * 60_000);

    accountScope.switchTo(null); // sign-out
    const s = useStudioSession.getState();
    // Nothing left to post, to broadcast as a studio room, or to show the next
    // person as a summary.
    expect(s.session).toBeNull();
    expect(s.sessionMs).toBe(0);
    expect(s.sessionTools).toEqual([]);
    expect(s.sessionEvents).toEqual([]);
    expect(s.summary).toBeNull();
  });

  it("never posts one account's session under the next account's token", () => {
    accountScope.switchTo("ada");
    useStudioSession.getState().enter();
    useStudioSession.getState().accrue(20 * 60_000);

    accountScope.switchTo(null);
    accountScope.switchTo("bob"); // the next student signs in on the same device
    useStudioSession.getState().leave();
    expect(mockedRecord).not.toHaveBeenCalled();
  });
});
