import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAchievementsOpen, useAchievementsOpen } from "./useAchievementsOpen.ts";

/** A working localStorage for the round-trip tests — vitest's node env has none. */
function stubStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  });
  return map;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("achievement cabinet fold", () => {
  it("opens for a player who has never folded it", () => {
    // No storage at all (vitest's node env) and an empty store both read open,
    // so the badges stay discoverable until the player chooses otherwise.
    expect(loadAchievementsOpen()).toBe(true);
    stubStorage();
    expect(loadAchievementsOpen()).toBe(true);
  });

  it("restores however the player left it", () => {
    stubStorage({ "tentacle.account.achievementsOpen": "0" });
    expect(loadAchievementsOpen()).toBe(false);
    vi.unstubAllGlobals();
    stubStorage({ "tentacle.account.achievementsOpen": "1" });
    expect(loadAchievementsOpen()).toBe(true);
  });

  it("persists each toggle as the next visit's default", () => {
    stubStorage();
    useAchievementsOpen.getState().setOpen(false);
    expect(useAchievementsOpen.getState().open).toBe(false);
    expect(loadAchievementsOpen()).toBe(false);

    useAchievementsOpen.getState().setOpen(true);
    expect(useAchievementsOpen.getState().open).toBe(true);
    expect(loadAchievementsOpen()).toBe(true);
  });
});
