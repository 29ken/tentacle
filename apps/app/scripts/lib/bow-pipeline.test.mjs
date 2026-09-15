/**
 * The bow-control harnesses' front-end has to START. It is run by hand, never by CI,
 * so when the package it imported was removed from the app it kept importing it for
 * days and both harnesses died on their first line — the thresholds they calibrate
 * (bowScore.ts) could not be re-checked, and the one way to unblock them locally was
 * to reinstall the GPL package the app had just dropped. This is the import CI never
 * did: load the module and push one known tone through the same pipeline.
 */
import { describe, expect, it } from "vitest";

import { frames, HOP, RMS_SILENT, WINDOW } from "./bow-pipeline.mjs";

const SR = 48000;

function tone(hz, seconds, amplitude) {
  const pcm = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < pcm.length; i++) pcm[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / SR);
  return pcm;
}

describe("the bow-check pipeline", () => {
  it("frames like the worklet and hears the app's own detector", () => {
    const pcm = tone(440, 0.5, 0.2);
    const out = frames(pcm, SR);
    expect(out).toHaveLength(Math.floor((pcm.length - WINDOW) / HOP) + 1);
    // Steady sine: every frame is loud, periodic and on pitch — the engine is the one
    // from src/pitch/detector.ts, so anything it would flag on the phone shows here.
    for (const f of out) {
      expect(f.rms).toBeGreaterThan(RMS_SILENT);
      expect(f.clarity).toBeGreaterThan(0.9);
      expect(Math.abs(1200 * Math.log2(f.hz / 440))).toBeLessThan(10);
    }
  });

  it("reports silence as unvoiced without touching the detector", () => {
    const out = frames(new Float32Array(WINDOW * 3), SR);
    expect(out.length).toBeGreaterThan(0);
    for (const f of out) expect(f).toMatchObject({ hz: 0, clarity: 0 });
  });
});
