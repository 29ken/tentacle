// The ladder's state has one job: never strand a beginner. These cover the two
// ways it could — losing their place, or refusing to let go once they've
// outgrown it and leaving them on rung six forever.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SCOPED_BASES } from "../state/accountScope.ts";
import { FOUNDATION_LADDER } from "./foundation.ts";
import { FOUNDATION_KEY, useFoundation } from "./useFoundation.ts";

const reset = () => useFoundation.setState({ active: false, cleared: [] });

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    /* not available in this env */
  }
  reset();
});

describe("useFoundation", () => {
  it("offers nothing until a player says they're new", () => {
    expect(useFoundation.getState().current()).toBeNull();
  });

  it("starts at the first rung once begun", () => {
    useFoundation.getState().begin();
    expect(useFoundation.getState().current()?.id).toBe("open-d");
  });

  it("advances one rung at a time", () => {
    const s = useFoundation.getState();
    s.begin();
    s.clearRung("open-d");
    expect(useFoundation.getState().current()?.id).toBe("first-finger");
  });

  it("ignores a rung cleared twice", () => {
    const s = useFoundation.getState();
    s.begin();
    s.clearRung("open-d");
    s.clearRung("open-d");
    expect(useFoundation.getState().cleared).toEqual(["open-d"]);
  });

  it("steps OFF the ladder when the last rung is done", () => {
    // Otherwise a player who has earned a one-octave scale is parked on rung six
    // and never offered one.
    useFoundation.getState().begin();
    for (const r of FOUNDATION_LADDER) useFoundation.getState().clearRung(r.id);
    expect(useFoundation.getState().active).toBe(false);
    expect(useFoundation.getState().current()).toBeNull();
  });

  it("does not record progress for someone who never began", () => {
    useFoundation.getState().clearRung("open-d");
    expect(useFoundation.getState().cleared).toEqual([]);
  });

  it("keeps their place across a reload", () => {
    // The node test env has no localStorage, so stand one up: what's being
    // checked is that progress is WRITTEN, since losing it strands the players
    // least able to find their way back.
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => mem.clear(),
    });

    const s = useFoundation.getState();
    s.begin();
    s.clearRung("open-d");
    s.clearRung("first-finger");

    const saved = JSON.parse(mem.get("tentacle.foundation.v1")!);
    expect(saved.active).toBe(true);
    expect(saved.cleared).toEqual(["open-d", "first-finger"]);
    vi.unstubAllGlobals();
  });

  it("degrades to memory when storage is unavailable, rather than throwing", () => {
    // Private mode / an embedded webview: the ladder must still work for the session.
    const s = useFoundation.getState();
    expect(() => {
      s.begin();
      s.clearRung("open-d");
    }).not.toThrow();
    expect(useFoundation.getState().current()?.id).toBe("first-finger");
  });
});

describe("whose ladder it is", () => {
  it("is registered as account-personal data", () => {
    // Device-global, it followed the iPad: a beginner's rung replaced a three-year
    // player's practice-set row and opened their Tuner in the guided layout. Being
    // in SCOPED_BASES is also what clears it on sign-out and moves it on a rename.
    expect(SCOPED_BASES).toContain(FOUNDATION_KEY);
  });
});
