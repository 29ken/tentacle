import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateLatency, measureRoundTripLatency } from "./latency.ts";

const mic = vi.hoisted(() => ({ tracks: [] as { stopped: boolean; stop: () => void }[] }));
vi.mock("../audio/mic.ts", () => ({
  getMicStream: async () => {
    const track = {
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
    mic.tracks.push(track);
    return { getTracks: () => [track] } as unknown as MediaStream;
  },
}));

const SR = 44100;

/** Build a recording with a sharp spike `delaySec` after each click time. */
function withEchoes(clickTimes: number[], delaySec: number, totalSec = 3): Float32Array {
  const samples = new Float32Array(Math.round(totalSec * SR));
  for (const tc of clickTimes) {
    const idx = Math.round((tc + delaySec) * SR);
    for (let k = 0; k < 50 && idx + k < samples.length; k++) {
      // A short decaying burst.
      samples[idx + k] = (1 - k / 50) * (k % 2 ? 1 : -1);
    }
  }
  return samples;
}

describe("estimateLatency", () => {
  it("recovers a known round-trip delay", () => {
    const clicks = [0.2, 0.8, 1.4];
    const samples = withEchoes(clicks, 0.05); // 50 ms round-trip
    const res = estimateLatency({
      samples,
      sampleRate: SR,
      recStartCtxTime: 0,
      clickCtxTimes: clicks,
      outputLatencySec: 0,
    });
    expect(res.clicksDetected).toBe(3);
    expect(Math.abs(res.roundTripMs - 50)).toBeLessThan(5);
    expect(res.inputMs).toBeCloseTo(res.roundTripMs, 0); // no output latency subtracted
  });

  it("subtracts output latency for the input-side estimate", () => {
    const clicks = [0.3, 0.9];
    const samples = withEchoes(clicks, 0.06); // 60 ms round-trip
    const res = estimateLatency({
      samples,
      sampleRate: SR,
      recStartCtxTime: 0,
      clickCtxTimes: clicks,
      outputLatencySec: 0.02, // 20 ms reported output latency
    });
    expect(Math.abs(res.roundTripMs - 60)).toBeLessThan(6);
    expect(Math.abs(res.inputMs - 40)).toBeLessThan(6);
  });

  it("reports zero detections when the recording is silent", () => {
    const res = estimateLatency({
      samples: new Float32Array(SR),
      sampleRate: SR,
      recStartCtxTime: 0,
      clickCtxTimes: [0.2, 0.8],
      outputLatencySec: 0,
    });
    expect(res.clicksDetected).toBe(0);
  });
});

describe("measureRoundTripLatency", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("releases the mic when the audio context cannot be created", async () => {
    mic.tracks.length = 0;
    // Chrome throws here once the tab is at its AudioContext limit — the mic is
    // already open by then, so it has to be stopped on the way out.
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("too many contexts");
        }
      },
    );
    await expect(measureRoundTripLatency()).rejects.toThrow("too many contexts");
    expect(mic.tracks).toHaveLength(1);
    expect(mic.tracks[0].stopped).toBe(true);
  });
});
