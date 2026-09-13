/**
 * A run grades with the ACTIVE route's calibration, not with whatever number was
 * persisted last.
 *
 * The stage — where every piece with notation is played from — never mounts the
 * settings bar whose mount effect used to re-apply the route profile, so a player
 * who calibrated on the speaker and then paired AirPods was graded with the speaker's
 * number: every note window 100+ ms early. `latencyForRun` is what the run asks at
 * start; this pins that it resolves the route rather than reading the stale value.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const AIRPODS = { external: true, port: "BluetoothA2DPOutput", name: "AirPods Pro" };
const SPEAKER = { external: false, port: "Speaker", name: "Speaker" };

// The store reads localStorage as it is created, so the stub has to exist first.
const { store, route } = vi.hoisted(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  } as never;
  const route: { current: unknown; fail: boolean } = { current: null, fail: false };
  return { store, route };
});

vi.mock("../audio/audioRoute.ts", () => ({
  detectAudioRoute: async () => {
    if (route.fail) throw new Error("no bridge");
    return route.current;
  },
}));

const { latencyForRun, routeKeyOf, useLatency } = await import("./useLatency.ts");

beforeEach(() => {
  store.clear();
  route.fail = false;
  // Calibrated on the speaker most recently (that is the persisted active value), with
  // an older AirPods profile on file.
  store.set(
    "tentacle.latency.profiles",
    JSON.stringify({ [routeKeyOf(SPEAKER)]: 45, [routeKeyOf(AIRPODS)]: 190 }),
  );
  useLatency.setState({ inputMs: 45, routeCalibrated: true, routeName: SPEAKER.name });
});

describe("latencyForRun", () => {
  it("grades with the profile of the route that is active NOW", async () => {
    route.current = AIRPODS;
    await expect(latencyForRun()).resolves.toBe(190);
    expect(useLatency.getState().routeName).toBe("AirPods Pro");
    expect(useLatency.getState().routeCalibrated).toBe(true);
  });

  it("keeps the active value for a route never calibrated, flagged as such", async () => {
    route.current = { external: true, port: "Headphones", name: "Wired" };
    await expect(latencyForRun()).resolves.toBe(45);
    expect(useLatency.getState().routeCalibrated).toBe(false);
  });

  it("never costs the run when route detection fails", async () => {
    route.fail = true;
    await expect(latencyForRun()).resolves.toBe(45);
  });
});
