import { describe, expect, it } from "vitest";
import { resolveRoute, routeKeyOf } from "./useLatency.ts";

const AIRPODS = { external: true, port: "BluetoothA2DPOutput", name: "AirPods Pro" };
const SPEAKER = { external: false, port: "Speaker", name: "Speaker" };

describe("routeKeyOf", () => {
  it("keys per device (two Bluetooth headsets differ) and buckets unknown as default", () => {
    expect(routeKeyOf(AIRPODS)).not.toBe(routeKeyOf({ ...AIRPODS, name: "Soundcore Q30" }));
    expect(routeKeyOf(SPEAKER)).toBe("Speaker:Speaker");
    expect(routeKeyOf(null)).toBe("default");
  });
});

describe("resolveRoute", () => {
  const profiles = { [routeKeyOf(SPEAKER)]: 18, [routeKeyOf(AIRPODS)]: 160 };

  it("applies the route's saved profile", () => {
    expect(resolveRoute(profiles, AIRPODS, 18)).toEqual({ inputMs: 160, routeCalibrated: true });
    expect(resolveRoute(profiles, SPEAKER, 160)).toEqual({ inputMs: 18, routeCalibrated: true });
  });

  it("keeps the active value for an uncalibrated route, but flags it", () => {
    const wired = { external: true, port: "Headphones", name: "Wired" };
    expect(resolveRoute(profiles, wired, 18)).toEqual({ inputMs: 18, routeCalibrated: false });
  });
});
