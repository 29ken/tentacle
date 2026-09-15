/**
 * A tick the scheduler lets through slightly behind the clock (see catchUp) has to
 * SOUND, not merely light its beat. Covered against a fake AudioContext that records
 * every time the synths book, because the failure is silent by construction: a stop()
 * booked in the past is clamped to now, and a click that starts and stops in the same
 * instant raises no error — it just isn't there.
 */
import { describe, expect, it, vi } from "vitest";
import { playTick, type SoundId } from "./useMetronome.ts";

// The clicks route through the ring/silent gate, which probes real media elements —
// irrelevant here, so send them straight to the destination (as accompaniment.test does).
vi.mock("../audio/silentGate.ts", () => ({
  gatedDestination: (ctx: { destination: unknown }) => ctx.destination,
}));

/** Every audio-clock time a click booked, and the start/stop pair of its source. */
interface Booked {
  times: number[];
  start: number | null;
  stop: number | null;
}

class FakeCtx {
  sampleRate = 48000;
  currentTime = 0;
  booked: Booked = { times: [], start: null, stop: null };
  destination = { connect: () => this.destination };

  private param() {
    const b = this.booked;
    return {
      value: 0,
      setValueAtTime: (_v: number, t: number) => void b.times.push(t),
      exponentialRampToValueAtTime: (_v: number, t: number) => void b.times.push(t),
      linearRampToValueAtTime: (_v: number, t: number) => void b.times.push(t),
    };
  }

  private node() {
    const b = this.booked;
    return {
      connect: (dest: unknown) => dest,
      start: (t: number) => {
        b.start = t;
        b.times.push(t);
      },
      stop: (t: number) => {
        b.stop = t;
        b.times.push(t);
      },
      type: "",
      buffer: null as unknown,
      gain: this.param(),
      frequency: this.param(),
      Q: this.param(),
    };
  }

  createGain = () => this.node();
  createOscillator = () => this.node();
  createBufferSource = () => this.node();
  createBiquadFilter = () => this.node();
  createBuffer(_ch: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
}

function tick(sound: SoundId, when: number, now: number): Booked {
  const ctx = new FakeCtx();
  ctx.currentTime = now;
  playTick(ctx as unknown as AudioContext, when, sound, 1);
  return ctx.booked;
}

const VOICES: SoundId[] = ["click", "beep", "wood"];

describe("playTick behind the clock", () => {
  it("plays a late click whole from now instead of booking its envelope in the past", () => {
    for (const sound of VOICES) {
      // 79ms behind — right up to catchUp's tolerance. Anchored on `when`, the whole
      // 45–60ms envelope would already be over before the source could start.
      const onTime = tick(sound, 10.0, 10.0);
      const late = tick(sound, 10.0, 10.079);
      expect(late.start).toBe(10.079);
      // Nothing about the click is booked behind the clock…
      for (const t of late.times) expect(t).toBeGreaterThanOrEqual(10.079);
      // …and it lasts exactly as long as a punctual one — a shortened tail is the
      // 20–40ms case the ear hears as a weaker click.
      expect(late.stop! - late.start!).toBeCloseTo(onTime.stop! - onTime.start!, 9);
    }
  });

  it("leaves a punctual click on its booked time", () => {
    for (const sound of VOICES) {
      const b = tick(sound, 10.1, 10.0);
      expect(b.start).toBe(10.1);
      for (const t of b.times) expect(t).toBeGreaterThanOrEqual(10.1);
    }
  });
});
