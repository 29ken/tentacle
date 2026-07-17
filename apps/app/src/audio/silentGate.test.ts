import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// silentGate caches the silent state at module scope, so each case mocks
// ./silentMode.ts then imports the module fresh.
afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.clearAllMocks();
});

beforeEach(() => {
  vi.useFakeTimers();
});

/** The bits of AudioContext/GainNode that gatedDestination + applyAll touch. */
function fakeCtx() {
  const gain = {
    value: 1,
    cancelScheduledValues: vi.fn(),
    setTargetAtTime: vi.fn(),
  };
  const node = { gain, connect: vi.fn(), context: null as unknown };
  const ctx = {
    state: "running",
    currentTime: 0,
    destination: {},
    createGain: () => {
      node.context = ctx;
      return node;
    },
  };
  return { ctx: ctx as unknown as AudioContext, gain };
}

/** Load silentGate with isSilentMode returning the given readings, in order. */
async function loadWithReadings(...readings: boolean[]) {
  const isSilentMode = vi.fn();
  for (const r of readings) isSilentMode.mockResolvedValueOnce(r);
  isSilentMode.mockResolvedValue(readings.at(-1) ?? false); // steady state after
  vi.doMock("./silentMode.ts", () => ({ isSilentMode }));
  const mod = await import("./silentGate.ts");
  return { ...mod, isSilentMode };
}

/** Let the probe's awaits + its CONFIRM_MS delay run to completion. */
const settle = () => vi.advanceTimersByTimeAsync(1000);

describe("silentGate muting", () => {
  it("does not mute on a single spurious 'silent' reading", async () => {
    // The regression: the native probe infers silent from timing, so a probe that
    // lands while the audio session is still coming back (app just resumed from
    // sleep) reads as silent even though the ringer is on. Acting on that one
    // reading muted every sound in the app until relaunch.
    const { gatedDestination, isSilentMode } = await loadWithReadings(true, false);
    const { ctx, gain } = fakeCtx();

    gatedDestination(ctx);
    await settle();

    expect(gain.setTargetAtTime).not.toHaveBeenCalled(); // never muted
    expect(isSilentMode).toHaveBeenCalledTimes(2); // read, then confirmed
  });

  it("mutes when the silent reading is confirmed", async () => {
    const { gatedDestination, isSilentMode } = await loadWithReadings(true, true);
    const { ctx, gain } = fakeCtx();

    gatedDestination(ctx);
    await settle();

    expect(isSilentMode).toHaveBeenCalledTimes(2);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(0, expect.anything(), expect.anything());
  });

  it("un-mutes immediately, without waiting for a confirmation", async () => {
    // Asymmetry is deliberate: a wrong un-mute costs one unexpected sound, a wrong
    // mute costs the whole app's audio — so only muting pays for a second look.
    const { gatedDestination, isSilentMode } = await loadWithReadings(true, true, false);
    const { ctx, gain } = fakeCtx();

    gatedDestination(ctx); // confirmed silent -> muted
    await settle();
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(0, expect.anything(), expect.anything());
    const callsAfterMute = isSilentMode.mock.calls.length;

    gatedDestination(ctx); // switch flipped back
    await settle();

    expect(isSilentMode).toHaveBeenCalledTimes(callsAfterMute + 1); // one read, no confirm
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(1, expect.anything(), expect.anything());
  });

  it("keeps the last known state when the probe throws", async () => {
    const isSilentMode = vi.fn().mockRejectedValue(new Error("plugin gone"));
    vi.doMock("./silentMode.ts", () => ({ isSilentMode }));
    const { gatedDestination } = await import("./silentGate.ts");
    const { ctx, gain } = fakeCtx();

    gatedDestination(ctx);
    await settle();

    expect(gain.setTargetAtTime).not.toHaveBeenCalled();
  });
});
