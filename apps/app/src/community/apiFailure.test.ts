/**
 * Reading a failure by its STATUS. The automatic sign-out used to match the
 * server's prose (`/sign in/i`), which is why these cases exist: a 401 whose
 * body isn't this API's JSON left the app wedged with a dead token and nothing
 * that could recover it, and an unrelated failure whose words happened to
 * include "sign in" banked a strike towards signing a good session out.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/community.ts";
import { isNoLongerYours, isSessionRejected } from "./apiFailure.ts";

/** An ApiError as `request` builds one: whatever the body said, plus the status.
 *  JSON by default, as every answer the API itself writes is. */
function apiError(status: number, message: string, headers: Record<string, string> = {}): ApiError {
  return new ApiError(
    message,
    new Response(null, { status, headers: { "Content-Type": "application/json", ...headers } }),
  );
}

describe("isSessionRejected", () => {
  it("is true for the 401 the API sends today", () => {
    expect(isSessionRejected(apiError(401, "sign in to do that"))).toBe(true);
  });

  it("is true for a 401 that doesn't say 'sign in'", () => {
    // A proxy, a load balancer or a reworded detail answering for the API. The
    // session is just as dead, and the app has to be able to recover it.
    expect(isSessionRejected(apiError(401, "<html>401 Unauthorized</html>"))).toBe(true);
    expect(isSessionRejected(apiError(401, "token expired"))).toBe(true);
  });

  it("is false for a network error, whatever it says", () => {
    // The offline branch throws a plain Error with no status: never sign out.
    expect(isSessionRejected(new Error("Can't reach the practice server."))).toBe(false);
    expect(isSessionRejected(new Error("please sign in and try again"))).toBe(false);
  });

  it("is false for any other status", () => {
    expect(isSessionRejected(apiError(403, "sign in to do that"))).toBe(false);
    expect(isSessionRejected(apiError(500, "sign in"))).toBe(false);
  });
});

describe("isNoLongerYours", () => {
  it("is true when the class isn't ours or isn't there", () => {
    expect(isNoLongerYours(apiError(403, "you're not in this class"))).toBe(true);
    expect(isNoLongerYours(apiError(404, "no such class"))).toBe(true);
  });

  it("is false for a consent block", () => {
    // An under-13 waiting on a parent is refused with 403 too, and their class
    // has not gone anywhere — dropping its cache would be wrong.
    expect(
      isNoLongerYours(
        apiError(403, "a parent needs to approve this account", {
          "X-Consent-Required": "parental_consent_required",
        }),
      ),
    ).toBe(false);
    expect(
      isNoLongerYours(
        apiError(403, "tell us the year you were born", {
          "X-Consent-Required": "age_unknown",
        }),
      ),
    ).toBe(false);
  });

  it("is false offline and on a server error", () => {
    expect(isNoLongerYours(new Error("Can't reach the practice server."))).toBe(false);
    expect(isNoLongerYours(apiError(500, "boom"))).toBe(false);
  });

  it("is false for a 403 or 404 the API did not write", () => {
    // An edge page — a bot challenge, a maintenance page — has the status and no
    // consent header, and no membership has changed. Acting on it deleted the
    // class's offline copy, which is the one thing the cache exists to keep.
    expect(
      isNoLongerYours(
        apiError(403, "<html>Attention Required!</html>", { "Content-Type": "text/html" }),
      ),
    ).toBe(false);
    expect(
      isNoLongerYours(apiError(404, "<html>Not Found</html>", { "Content-Type": "text/html" })),
    ).toBe(false);
  });
});
