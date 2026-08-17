/**
 * The home practice set is ticked off BY STEP ID (see useDailyProgress), and a
 * routine the player never edited is never written to storage — so the default
 * routine has to come back with the SAME ids on the next launch. It didn't:
 * ids were minted per load, so swiping the app away (which kills it) handed the
 * home screen four new ids and a finished set read "up next — Tune up" again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  } as Storage;
}

/** A cold launch: a fresh module registry over whatever storage the device kept. */
async function launch() {
  vi.resetModules();
  const { usePracticeSet } = await import("./usePracticeSet.ts");
  const { useDailyProgress } = await import("./useDailyProgress.ts");
  return { steps: usePracticeSet.getState().steps, progress: useDailyProgress };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("practice set across launches", () => {
  it("gives the default routine the same ids every launch", async () => {
    const first = await launch();
    const second = await launch();
    expect(second.steps.map((s) => s.id)).toEqual(first.steps.map((s) => s.id));
  });

  it("still shows a finished set as finished after a relaunch", async () => {
    vi.stubGlobal("localStorage", memoryStorage());

    const first = await launch();
    for (const step of first.steps) first.progress.getState().markDone(step.id);

    const second = await launch();
    const done = second.progress.getState().done;
    // What the home screen asks: is anything still "up next"? (-1 = all done.)
    expect(second.steps.findIndex((s) => !done.includes(s.id))).toBe(-1);
  });

  it("keeps a half-finished set half finished (up next is the next step, not the first)", async () => {
    vi.stubGlobal("localStorage", memoryStorage());

    const first = await launch();
    first.progress.getState().markDone(first.steps[0].id);

    const second = await launch();
    const done = second.progress.getState().done;
    expect(second.steps.findIndex((s) => !done.includes(s.id))).toBe(1);
    expect(second.steps[0].kind).toBe("tuning");
  });
});
