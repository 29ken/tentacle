import { afterEach, describe, expect, it, vi } from "vitest";
import { detectHeadphones } from "./headphones.ts";

function mockOutputs(labels: string[]) {
  const devices = labels.map((label) => ({ kind: "audiooutput", label }));
  vi.stubGlobal("navigator", {
    mediaDevices: { enumerateDevices: () => Promise.resolve(devices) },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("detectHeadphones", () => {
  it("flags headphones from the device label", async () => {
    mockOutputs(["AirPods Pro", "MacBook Pro Speakers"]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(true);
    expect(s.known).toBe(true);
  });

  it("reports built-in speakers as not headphones", async () => {
    mockOutputs(["MacBook Pro Speakers"]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(true);
  });

  it("is unknown when labels are unavailable", async () => {
    mockOutputs(["", ""]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(false);
  });

  it("degrades gracefully without the API", async () => {
    vi.stubGlobal("navigator", {});
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(false);
  });
});
