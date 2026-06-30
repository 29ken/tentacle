import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_AUTH_STRIKES, clearAuthStrikes, noteAuthStrike } from "./useCommunityAuth.ts";

/** A tiny in-memory localStorage so the strike counter actually persists across
 *  calls (vitest's node env has no functional localStorage of its own). */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("session re-validation strikes", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memStorage());
    clearAuthStrikes();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("counts consecutive rejections and signs out only at the threshold", () => {
    // A lone 401 (cold-start / wrong replica) is one strike — below the threshold,
    // so the caller keeps you signed in. The second consecutive one trips it.
    expect(MAX_AUTH_STRIKES).toBe(2);
    expect(noteAuthStrike()).toBe(1);
    expect(noteAuthStrike()).toBe(MAX_AUTH_STRIKES);
  });

  it("a good response resets the count, so strikes must be back-to-back", () => {
    noteAuthStrike();
    noteAuthStrike();
    clearAuthStrikes(); // me() succeeded
    expect(noteAuthStrike()).toBe(1); // starts over, not at three
  });

  it("without storage, never throws and stays a single strike (never trips)", () => {
    vi.unstubAllGlobals(); // node env: no localStorage -> guarded fallback
    expect(noteAuthStrike()).toBe(1);
    expect(noteAuthStrike()).toBe(1);
    expect(() => clearAuthStrikes()).not.toThrow();
  });
});
