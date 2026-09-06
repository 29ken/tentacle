import { describe, it, expect } from "vitest";
import { nextProbeDelay } from "./useConnectivityWatchdog.ts";

describe("nextProbeDelay", () => {
  it("doubles the wait between unanswered probes", () => {
    expect(nextProbeDelay(5000)).toBe(10000);
    expect(nextProbeDelay(10000)).toBe(20000);
  });

  it("never backs off past a minute, so recovery stays prompt", () => {
    let d = 5000;
    for (let i = 0; i < 20; i++) d = nextProbeDelay(d);
    expect(d).toBe(60000);
  });
});
