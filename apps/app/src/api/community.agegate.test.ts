// The legacy age gate: an account created before the gate was mandatory holds a
// valid session and 403s on every write. Nothing re-runs sign-in for it, so the API
// client asks in place and replays the blocked request. These cover the two ways
// that can go wrong: never asking (the account stays soft-bricked), and asking in a
// loop (the answer itself, or a dismissal, provoking another prompt forever).
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, community, isLegacyAgeGate, setAgeGateHandler } from "./community.ts";

const res = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ detail: "nope" }), { status, headers });

const gated = () => new ApiError("nope", res(403, { "X-Consent-Required": "age_unknown" }));

afterEach(() => {
  vi.unstubAllGlobals();
  setAgeGateHandler(null);
});

describe("isLegacyAgeGate", () => {
  it("fires on a 403 age_unknown from a signed-in account", () => {
    expect(isLegacyAgeGate(gated(), "tok", "/community/posts")).toBe(true);
  });

  it("ignores the SIGN-UP 400 — the sign-in flow owns that one", () => {
    // Welcome.tsx holds the verified provider token and re-exchanges it with the
    // answers. Intercepting here would race that and burn the token.
    const err = new ApiError("nope", res(400, { "X-Consent-Required": "age_unknown" }));
    expect(isLegacyAgeGate(err, "tok", "/community/oauth/google")).toBe(false);
  });

  it("never intercepts the age-gate answer itself", () => {
    // Otherwise a 403 on the answer would ask, answer, 403, ask… forever.
    expect(isLegacyAgeGate(gated(), "tok", "/community/me/age-gate")).toBe(false);
  });

  it("ignores a signed-out 403 — there's no account to gate", () => {
    expect(isLegacyAgeGate(gated(), null, "/community/posts")).toBe(false);
  });

  it("ignores an under-13 pending account", () => {
    const err = new ApiError("nope", res(403, { "X-Consent-Required": "parental_consent_required" }));
    expect(isLegacyAgeGate(err, "tok", "/community/posts")).toBe(false);
  });

  it("ignores unrelated failures", () => {
    expect(isLegacyAgeGate(new ApiError("boom", res(500)), "tok", "/x")).toBe(false);
    expect(isLegacyAgeGate(new Error("offline"), "tok", "/x")).toBe(false);
  });
});

describe("request retry through the gate", () => {
  /** A fetch that 403s with age_unknown until `granted` flips, then succeeds. */
  function gatingFetch(state: { granted: boolean }) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      const path = String(url);
      calls.push(path);
      if (state.granted) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify({ detail: "tell us the year you were born" }), {
        status: 403,
        headers: { "X-Consent-Required": "age_unknown" },
      });
    });
    return calls;
  }

  it("asks once, then replays the blocked request", async () => {
    const state = { granted: false };
    const calls = gatingFetch(state);
    let asked = 0;
    setAgeGateHandler(async () => {
      asked += 1;
      state.granted = true; // the prompt answered and the server said 'granted'
      return true;
    });

    await expect(community.me("tok")).resolves.toBeTruthy();
    expect(asked).toBe(1);
    expect(calls).toHaveLength(2); // original + replay
  });

  it("shares ONE prompt across requests that all fail together", async () => {
    // The pollers and syncs 403 at the same moment; stacking a modal per failure
    // would be unusable, so concurrent asks collapse into one.
    const state = { granted: false };
    gatingFetch(state);
    let asked = 0;
    setAgeGateHandler(async () => {
      asked += 1;
      await new Promise((r) => setTimeout(r, 5));
      state.granted = true;
      return true;
    });

    await Promise.all([
      community.me("tok"),
      community.me("tok"),
      community.me("tok"),
    ]);
    expect(asked).toBe(1);
  });

  it("gives up after one replay — a dismissal surfaces the original error", async () => {
    const state = { granted: false };
    const calls = gatingFetch(state);
    let asked = 0;
    setAgeGateHandler(async () => {
      asked += 1;
      return false; // dismissed, or answered under-13
    });

    await expect(community.me("tok")).rejects.toThrow();
    expect(asked).toBe(1);
    expect(calls).toHaveLength(1); // never replayed
  });

  it("fails exactly as before when no handler is registered", async () => {
    const state = { granted: false };
    const calls = gatingFetch(state);
    await expect(community.me("tok")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});
