/**
 * Tests for the auto-capture rule.
 *
 * These are written as SEQUENCES OF FRAMES rather than single calls, because every bug
 * this module can have is a bug about history: firing twice, a timer that silently
 * restarts, a dropout that resets a nearly-complete hold. A test that calls
 * `trackStability` once can't see any of them.
 *
 * `run` below is therefore the main tool: it drives the fold at a fixed frame interval
 * and returns every intermediate state, so an assertion can be made about the whole
 * timeline — in particular "exactly one state had shouldCapture", which is the property
 * a latch bug breaks and a spot check would miss.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Quad } from "./geom.ts";
import {
  DROPOUT_GRACE_MS,
  LOCK_LEAD_MS,
  MIN_PAGE_AREA,
  MOVE_TOLERANCE,
  STEADY_HOLD_MS,
  initialStability,
  isPlausiblePage,
  maxCornerShift,
  trackStability,
  type StabilityState,
} from "./autoCapture.ts";

/** A centred page quad covering most of the frame, optionally shifted bodily. */
function page(dx = 0, dy = 0, inset = 0.1): Quad {
  const a = inset;
  const b = 1 - inset;
  const p = (x: number, y: number): Pt => ({ x: x + dx, y: y + dy });
  return [p(a, a), p(b, a), p(b, b), p(a, b)];
}

/** The instant at which a run that started at t=0 should fire. */
const FIRE_AT = STEADY_HOLD_MS + LOCK_LEAD_MS;

/** Drive the fold over `frames` at `stepMs` apart, returning every state produced.
 *  Frames are (quad | null); the first frame lands at t = startMs + stepMs.
 *
 *  `startMs` matters more than it looks: `trackStability` assumes a MONOTONIC clock (it
 *  is handed performance.now() in the component), so continuing a timeline from a carried
 *  state must continue its clock too. Restarting at zero makes time run backwards and
 *  every duration goes negative — which is why this parameter exists rather than each
 *  test remembering to offset by hand. */
function run(
  frames: readonly (Quad | null)[],
  stepMs = 100,
  from: StabilityState = initialStability(),
  startMs = from.lastSeenMs ?? 0,
  enabled = true,
): StabilityState[] {
  const out: StabilityState[] = [];
  let s = from;
  frames.forEach((q, i) => {
    s = trackStability(s, q, startMs + (i + 1) * stepMs, enabled);
    out.push(s);
  });
  return out;
}

/** A steady stream of the same page for `ms`, at `stepMs` per frame. */
function steadyFrames(ms: number, stepMs = 100, quad: Quad = page()): Quad[] {
  return Array.from({ length: Math.ceil(ms / stepMs) }, () => quad);
}

const fireCount = (states: StabilityState[]) => states.filter((s) => s.shouldCapture).length;

describe("initialStability", () => {
  it("starts searching, armed, and not firing", () => {
    const s = initialStability();
    expect(s.status).toBe("searching");
    expect(s.quad).toBeNull();
    expect(s.shouldCapture).toBe(false);
    expect(s.armed).toBe(true);
    expect(s.progress).toBe(0);
  });
});

describe("isPlausiblePage", () => {
  it("rejects null", () => {
    expect(isPlausiblePage(null)).toBe(false);
  });

  it("accepts a page filling most of the frame", () => {
    expect(isPlausiblePage(page())).toBe(true);
  });

  it("rejects a quad too small to be the page being photographed", () => {
    // A 0.3 x 0.3 square = 9% of the frame, under MIN_PAGE_AREA.
    const small: Quad = [
      { x: 0.3, y: 0.3 },
      { x: 0.6, y: 0.3 },
      { x: 0.6, y: 0.6 },
      { x: 0.3, y: 0.6 },
    ];
    expect(isPlausiblePage(small)).toBe(false);
  });

  it("rejects a sliver even when its area passes", () => {
    // 1.0 x 0.25 = 25% of the frame, over MIN_PAGE_AREA, but the short edge is 0.05.
    const sliver: Quad = [
      { x: 0, y: 0.4 },
      { x: 1, y: 0.4 },
      { x: 1, y: 0.45 },
      { x: 0, y: 0.45 },
    ];
    expect(sliver[2].y - sliver[1].y).toBeLessThan(0.15);
    expect(isPlausiblePage(sliver)).toBe(false);
  });

  it("rejects a quad with a non-finite corner", () => {
    const broken = [...page()] as unknown as Pt[];
    broken[2] = { x: NaN, y: 0.9 };
    expect(isPlausiblePage(broken as unknown as Quad)).toBe(false);
  });

  it("area gate tracks MIN_PAGE_AREA rather than a hardcoded size", () => {
    // Centred squares a hair either side of the constant. Not tested exactly ON the
    // boundary: sqrt(MIN_PAGE_AREA) squared does not round-trip in binary floating point,
    // so an exact-boundary assertion tests IEEE 754, not this gate.
    const square = (side: number): Quad => {
      const lo = (1 - side) / 2;
      const hi = lo + side;
      return [
        { x: lo, y: lo },
        { x: hi, y: lo },
        { x: hi, y: hi },
        { x: lo, y: hi },
      ];
    };
    expect(isPlausiblePage(square(Math.sqrt(MIN_PAGE_AREA) * 1.02))).toBe(true);
    expect(isPlausiblePage(square(Math.sqrt(MIN_PAGE_AREA) * 0.98))).toBe(false);
  });
});

describe("maxCornerShift", () => {
  it("is zero for identical quads", () => {
    expect(maxCornerShift(page(), page())).toBe(0);
  });

  it("reports the WORST corner, not the average", () => {
    const a = page();
    const moved = [...a] as unknown as Pt[];
    moved[1] = { x: a[1].x + 0.2, y: a[1].y };
    // Three corners unmoved, one moved 0.2 — the mean would be 0.05.
    expect(maxCornerShift(a, moved as unknown as Quad)).toBeCloseTo(0.2, 6);
  });
});

describe("trackStability — locking", () => {
  it("does not fire before the hold has elapsed", () => {
    const states = run(steadyFrames(STEADY_HOLD_MS - 100));
    expect(fireCount(states)).toBe(0);
    expect(states[states.length - 1].status).toBe("holding");
  });

  it("reaches 'locked' at STEADY_HOLD_MS but waits out the lead before firing", () => {
    const states = run(steadyFrames(STEADY_HOLD_MS + 50));
    const last = states[states.length - 1];
    expect(last.status).toBe("locked");
    expect(last.progress).toBe(1);
    // Locked and visibly announced, but the shutter has NOT gone yet — this gap is the
    // whole point of LOCK_LEAD_MS.
    expect(fireCount(states)).toBe(0);
  });

  it("fires once the hold plus the lead have elapsed", () => {
    const states = run(steadyFrames(FIRE_AT + 200));
    expect(fireCount(states)).toBe(1);
    const at = states.findIndex((s) => s.shouldCapture);
    expect((at + 1) * 100).toBeGreaterThanOrEqual(FIRE_AT);
  });

  it("fires EXACTLY ONCE even when the page stays still for a long time", () => {
    // Ten seconds at 10Hz on a page that never moves: an unlatched rule fires ~90 times.
    const states = run(steadyFrames(10_000));
    expect(fireCount(states)).toBe(1);
    const after = states.slice(states.findIndex((s) => s.shouldCapture) + 1);
    expect(after.every((s) => !s.shouldCapture)).toBe(true);
    // …and it keeps reporting "locked" rather than pretending to search again.
    expect(after.every((s) => s.status === "locked")).toBe(true);
  });

  it("fires once regardless of frame rate", () => {
    for (const step of [16, 33, 100, 200]) {
      const frames = steadyFrames(FIRE_AT + 1000, step);
      expect(fireCount(run(frames, step))).toBe(1);
    }
  });
});

describe("trackStability — jitter and motion", () => {
  it("still locks through jitter below the tolerance", () => {
    // Alternating sub-threshold wobble, as a real hand produces.
    const wobble = MOVE_TOLERANCE * 0.4;
    const frames = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0 ? page() : page(wobble, -wobble),
    );
    const states = run(frames);
    expect(fireCount(states)).toBe(1);
  });

  it("a big move resets the hold timer", () => {
    // Nearly locked, then the phone is reframed, then it settles again.
    const frames = [...steadyFrames(STEADY_HOLD_MS - 100), page(0.3, 0), page(0.3, 0)];
    const states = run(frames);
    expect(fireCount(states)).toBe(0);
    const last = states[states.length - 1];
    expect(last.status).toBe("holding");
    // The timer restarted at the move, so almost no progress has been re-accumulated.
    expect(last.progress).toBeLessThan(0.3);
  });

  it("a move that keeps happening never locks", () => {
    // Drifting steadily past the tolerance on every frame — a slowly panning phone.
    const drift = MOVE_TOLERANCE * 2;
    const frames = Array.from({ length: 60 }, (_, i) => page(drift * i, 0, 0.2));
    const states = run(frames);
    expect(fireCount(states)).toBe(0);
    expect(states.every((s) => s.status !== "locked")).toBe(true);
  });

  it("does not charge the user for the EMA's convergence after a reframe", () => {
    // REGRESSION: the motion test once compared the SMOOTHED quad against the raw one, so
    // a phone that jumped to a new page and stopped dead was judged "still moving" for the
    // ~6 frames the filter needed to catch up — roughly 600ms of invented latency on every
    // reframe. Steadiness is raw-vs-raw, so a stopped phone locks in the normal time.
    const target = page(0.3, 0.05);
    const states = run([page(), ...steadyFrames(FIRE_AT + 300, 100, target)]);
    expect(fireCount(states)).toBe(1);
    // The move is measured on frame 2 (t=200), so the hold starts there. Allow one frame
    // of quantisation on top — the shutter can only fire on a frame — but nothing more:
    // the old smoothed-vs-raw rule needed a further six.
    const firedAt = (states.findIndex((s) => s.shouldCapture) + 1) * 100;
    expect(firedAt).toBeLessThanOrEqual(200 + FIRE_AT + 100);
  });

  it("re-arms after a reframe, so the next page also fires", () => {
    const first = run(steadyFrames(FIRE_AT + 200));
    expect(fireCount(first)).toBe(1);
    const carried = first[first.length - 1];
    expect(carried.armed).toBe(false);

    // Swing to the next sheet and settle on it.
    const second = run(
      [page(0.3, 0.05), ...steadyFrames(FIRE_AT + 200, 100, page(0.3, 0.05))],
      100,
      carried,
    );
    expect(fireCount(second)).toBe(1);
  });
});

describe("trackStability — losing the page", () => {
  it("resets to searching when the quad is gone for longer than the grace window", () => {
    const held = run(steadyFrames(STEADY_HOLD_MS - 200));
    const nulls = Array.from({ length: 6 }, () => null);
    const states = run(nulls, DROPOUT_GRACE_MS, held[held.length - 1]);
    const last = states[states.length - 1];
    expect(last.status).toBe("searching");
    expect(last.quad).toBeNull();
    expect(last.steadySince).toBeNull();
    expect(last.progress).toBe(0);
  });

  it("does not fire when the page reappears — the timer restarted", () => {
    const frames = [
      ...steadyFrames(STEADY_HOLD_MS),
      null,
      null,
      null,
      null,
      null,
      ...steadyFrames(300),
    ];
    // Frames 100ms apart, so five nulls is 500ms — well past DROPOUT_GRACE_MS.
    const states = run(frames);
    expect(fireCount(states)).toBe(0);
  });

  it("rides out a single dropped detection without losing the hold", () => {
    // One null frame in the middle: the drawn quad and the timer both survive.
    const frames = [...steadyFrames(400), null, ...steadyFrames(FIRE_AT)];
    const states = run(frames);
    expect(fireCount(states)).toBe(1);
    const atDropout = states[4];
    expect(atDropout.quad).not.toBeNull();
    expect(atDropout.steadySince).not.toBeNull();
  });

  it("treats an implausible quad exactly like a missing one", () => {
    const tiny: Quad = [
      { x: 0.45, y: 0.45 },
      { x: 0.55, y: 0.45 },
      { x: 0.55, y: 0.55 },
      { x: 0.45, y: 0.55 },
    ];
    const states = run(Array.from({ length: 20 }, () => tiny));
    expect(fireCount(states)).toBe(0);
    expect(states[states.length - 1].status).toBe("searching");
  });

  it("re-arms after a loss, so a second page fires after the camera comes back", () => {
    const first = run(steadyFrames(FIRE_AT + 200));
    let s = first[first.length - 1];
    expect(s.armed).toBe(false);

    // Page taken away for a good second.
    for (let i = 0; i < 4; i++) {
      s = trackStability(s, null, FIRE_AT + 400 + i * DROPOUT_GRACE_MS);
    }
    expect(s.armed).toBe(true);
    expect(s.status).toBe("searching");

    const second = run(steadyFrames(FIRE_AT + 200), 100, s);
    expect(fireCount(second)).toBe(1);
  });
});

describe("trackStability — the drawn quad", () => {
  it("adopts the first sighting exactly, with no smoothing lag", () => {
    const q = page();
    const [s] = run([q]);
    expect(s.quad).toEqual(q);
  });

  it("smooths toward a moved quad instead of snapping to it", () => {
    const states = run([page(), page(0.3, 0)]);
    const drawn = states[1].quad;
    expect(drawn).not.toBeNull();
    // Partway between the old and new positions, strictly inside both.
    expect(drawn![0].x).toBeGreaterThan(page()[0].x);
    expect(drawn![0].x).toBeLessThan(page(0.3, 0)[0].x);
  });

  it("converges on a held position, so the overlay comes to rest", () => {
    const target = page(0.2, 0);
    const states = run([page(), ...steadyFrames(2000, 100, target)]);
    const drawn = states[states.length - 1].quad!;
    expect(drawn[0].x).toBeCloseTo(target[0].x, 3);
  });

  /**
   * The latch must not be spent on a tick we were never going to act on.
   *
   * This is the "Auto does nothing until I wave the camera around" bug. With Auto off, the
   * caller ignored `shouldCapture` — but reaching it had already set `armed` false, and
   * only MOTION re-arms. So a user who lined up a page with Auto off, held still, and then
   * ticked the Auto box got a full progress bar, a pill reading "Got it — capturing", and
   * no photograph, indefinitely, because holding still is precisely what keeps `armed`
   * false.
   */
  describe("the firing latch respects whether auto-capture is even on", () => {
    it("does not fire, and does not burn the latch, while disabled", () => {
      const states = run(steadyFrames(FIRE_AT + 500), 100, initialStability(), 0, false);
      expect(fireCount(states)).toBe(0);
      // The lock itself is still tracked and shown — only the shutter is withheld.
      expect(states[states.length - 1].status).toBe("locked");
      expect(states[states.length - 1].progress).toBe(1);
      expect(states[states.length - 1].armed).toBe(true);
    });

    it("fires on the next tick when auto-capture is switched on mid-hold", () => {
      // Hold still, with Auto off, well past the point it would have fired.
      const holding = run(steadyFrames(FIRE_AT + 500), 100, initialStability(), 0, false);
      const carried = holding[holding.length - 1];
      expect(carried.shouldCapture).toBe(false);

      // Now the user ticks the box — WITHOUT moving the camera, which is the whole point.
      const after = run(steadyFrames(300), 100, carried, carried.lastSeenMs!, true);
      expect(after[0].shouldCapture).toBe(true);
      // And still exactly once: enabling re-opens nothing that should stay shut.
      expect(fireCount(after)).toBe(1);
    });

    it("still fires exactly once when enabled throughout", () => {
      expect(fireCount(run(steadyFrames(FIRE_AT + 1000)))).toBe(1);
    });
  });

  it("steadiness is judged on raw input, so smoothing cannot fake a lock", () => {
    // A phone swinging back and forth well past the tolerance. The EMA of this sequence
    // is nearly stationary, so a rule that tested the SMOOTHED quad would happily lock.
    const frames = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0 ? page(-0.15, 0, 0.2) : page(0.15, 0, 0.2),
    );
    const states = run(frames);
    expect(fireCount(states)).toBe(0);
  });
});
