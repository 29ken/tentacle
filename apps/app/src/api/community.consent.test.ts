// The age gate is a security control, so its client half gets a check: the server
// signals "we never established this account's age" with an X-Consent-Required
// header, and the client MUST notice it. If needsAgeGate() ever silently returns
// false, a provider sign-up just fails with a confusing error and the user is stuck.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, community, isChildProviderRefusal, needsAgeGate } from "./community.ts";

const res = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ detail: "nope" }), { status, headers });

afterEach(() => vi.unstubAllGlobals());

describe("age-gate signalling", () => {
  it("recognises age_unknown on both the sign-up 400 and the write 403", () => {
    // The server sends the same header from two places; the client treats them alike.
    for (const status of [400, 403]) {
      const err = new ApiError("nope", res(status, { "X-Consent-Required": "age_unknown" }));
      expect(err.status).toBe(status);
      expect(needsAgeGate(err)).toBe(true);
    }
  });

  it("does NOT confuse a pending under-13 account with an unasked one", () => {
    // 'pending' means a parent must approve — prompting for a birth year again
    // would be wrong (and would let a child re-answer their way to 'granted').
    const err = new ApiError(
      "nope",
      res(403, { "X-Consent-Required": "parental_consent_required" }),
    );
    expect(err.consentRequired).toBe("parental_consent_required");
    expect(needsAgeGate(err)).toBe(false);
  });

  it("tells the under-13 provider refusal apart from the unanswered gate", () => {
    // A provider sign-up whose age answer is under-13 is refused outright (the
    // identity is an email of the child's); the sign-in flow lets go of the token
    // and goes to the username sign-up instead of retrying, so it must not read
    // as "ask for the birth year again".
    const refused = new ApiError(
      "under-13s sign up with a username, a password and a parent's email — go back and choose that",
      res(400, { "X-Consent-Required": "parent_signup_required" }),
    );
    expect(refused.consentRequired).toBe("parent_signup_required");
    expect(isChildProviderRefusal(refused)).toBe(true);
    expect(needsAgeGate(refused)).toBe(false);
    // …and the gate's own 400 is not the refusal.
    const unasked = new ApiError("nope", res(400, { "X-Consent-Required": "age_unknown" }));
    expect(isChildProviderRefusal(unasked)).toBe(false);
    expect(isChildProviderRefusal(new ApiError("nope", res(400)))).toBe(false);
    expect(isChildProviderRefusal(new Error("offline"))).toBe(false);
  });

  it("ignores unrelated failures and non-ApiError throws", () => {
    expect(needsAgeGate(new ApiError("boom", res(500)))).toBe(false);
    expect(needsAgeGate(new Error("offline"))).toBe(false);
    expect(needsAgeGate(null)).toBe(false);
  });

  it("still behaves as a plain Error for callers that only read .message", () => {
    const err = new ApiError("that username is taken", res(409));
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("that username is taken");
  });

  it("sends the gate on provider sign-up, and omits it for a returning user", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ token: "t", user: {} }), { status: 200 });
    });

    await community.loginWithGoogle("id-tok", { birthYear: 2010, acceptedTerms: true });
    expect(JSON.parse(bodies[0]!)).toMatchObject({ birth_year: 2010, accepted_terms: true });

    // A returning user is never re-asked, so the fields go out empty.
    await community.loginWithGoogle("id-tok");
    expect(JSON.parse(bodies[1]!)).toMatchObject({ birth_year: null, accepted_terms: false });
  });
});
