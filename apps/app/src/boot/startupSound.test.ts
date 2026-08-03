import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// startupSound keeps its AudioContext at module scope, so each case installs a fake
// window.AudioContext and imports the module fresh.
afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.clearAllMocks();
});

beforeEach(() => {
  vi.useFakeTimers();
});

/** A context whose resume() we settle by hand, so a test can put the audio session
 *  back at any point — the way iOS does, whenever it feels like it. */
function fakeCtx(state: AudioContextState | "interrupted") {
  let release: (() => void) | null = null;
  const oscillators: { start: number }[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    setTargetAtTime: vi.fn(),
  });
  const ctx = {
    state,
    currentTime: 0,
    sampleRate: 48000,
    destination: {},
    resume: vi.fn(
      () =>
        new Promise<void>((res) => {
          release = res;
        }),
    ),
    createGain: () => ({ gain: param(), connect: vi.fn(() => ctx.createGain()) }),
    createDynamicsCompressor: () => ({
      threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
      connect: vi.fn(() => ctx.createGain()),
    }),
    createBiquadFilter: () => ({ type: "", frequency: param(), Q: param(), connect: vi.fn(() => ctx.createGain()) }),
    createConvolver: () => ({ buffer: null, connect: vi.fn(() => ctx.createGain()) }),
    createBuffer: (_ch: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
    createOscillator: () => {
      const osc = { type: "", frequency: param(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      oscillators.push(osc as unknown as { start: number });
      return osc;
    },
  };
  return {
    ctx,
    /** Hand the audio session back, as iOS does at didBecomeActive. */
    async giveSessionBack() {
      ctx.state = "running";
      release?.();
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Notes only exist once the chime has actually been rendered. */
    sounded: () => oscillators.length > 0,
  };
}

async function load(state: AudioContextState | "interrupted") {
  const fake = fakeCtx(state);
  vi.stubGlobal("window", {
    AudioContext: function () {
      return fake.ctx;
    },
    addEventListener: vi.fn(),
    setInterval: setInterval,
    clearInterval: clearInterval,
  });
  vi.doMock("../audio/silentGate.ts", () => ({ gatedDestination: () => fake.ctx.destination }));
  const mod = await import("./startupSound.ts");
  return { ...mod, ...fake };
}

describe("startup chime", () => {
  it("sounds straight away when the audio session is live", async () => {
    const t = await load("running");
    t.playStartupSound();
    expect(t.sounded()).toBe(true);
  });

  it("still sounds if the session comes back while the mark is drawing", async () => {
    // The ordinary resume-from-sleep: iOS returns the session a beat late, but the
    // intro is still on screen, so the chime belongs to it.
    const t = await load("interrupted" as AudioContextState);
    t.playStartupSound();
    expect(t.sounded()).toBe(false);
    await t.giveSessionBack();
    expect(t.sounded()).toBe(true);
  });

  it("drops a chime whose session comes back after the animation is gone", async () => {
    // The regression Ken hit: wake the iPad with the app open and the intro music
    // played with no intro animation. iOS only re-activates the audio session at
    // didBecomeActive, which can land after the whole intro has drawn and lifted —
    // a chime then has nothing to accompany, so it must not play at all.
    const t = await load("interrupted" as AudioContextState);
    t.playStartupSound();
    t.cancelStartupSound(); // the intro moved past its draw phase
    await t.giveSessionBack();
    expect(t.sounded()).toBe(false);
  });

  it("holds the intro while the session is parked, and releases when it returns", async () => {
    const t = await load("interrupted" as AudioContextState);
    let done = false;
    void t.waitForStartupSound(1500).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(false); // still holding the blank veil
    await t.giveSessionBack();
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true); // session back — ink in now
  });

  it("gives up waiting once the cap is spent, so the intro never stalls", async () => {
    const t = await load("interrupted" as AudioContextState);
    let done = false;
    void t.waitForStartupSound(1500).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1600);
    expect(done).toBe(true);
  });
});
