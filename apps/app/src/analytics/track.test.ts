/**
 * Analytics client behaviour, exercised through a mocked fetch. Runs in vitest's
 * Node environment (no localStorage — the queue stays in-memory), so we assert on
 * what reaches the network rather than on storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useAnalyticsPrefs } from "../state/useAnalyticsPrefs.ts";
import {
  __resetAnalyticsForTest,
  clearAnalyticsQueue,
  flushAnalytics,
  track,
  trackSignOut,
} from "./track.ts";
import { accountScope } from "../state/accountScope.ts";

interface FetchCall {
  url: string;
  body: { events: { name: string; props?: Record<string, unknown>; session_id: string }[] };
  headers: Record<string, string>;
}

function lastCall(fn: ReturnType<typeof vi.fn>): FetchCall {
  const [url, init] = fn.mock.calls[fn.mock.calls.length - 1] as [string, RequestInit];
  return {
    url,
    body: JSON.parse(init.body as string),
    headers: init.headers as Record<string, string>,
  };
}

function mockFetch(ok = true) {
  const fn = vi.fn(
    async () =>
      ({ ok, json: async () => ({ accepted: 1, skipped: 0 }) }) as unknown as Response,
  );
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

beforeEach(() => {
  __resetAnalyticsForTest();
  useAnalyticsPrefs.setState({ enabled: true });
  useCommunityAuth.setState({ token: null, user: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("track + flushAnalytics", () => {
  it("holds a queue built before consent lapsed instead of uploading it", async () => {
    const fetchFn = mockFetch();
    track("app_open");
    // Consent goes back to pending AFTER the event was queued — a re-prompt, or a
    // fresh under-13 account. The enqueue gate has already been passed, so only a
    // flush-time check can stop this going out.
    useCommunityAuth.setState({ user: { consent_status: "pending" } as never });
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();

    // Granted: the held events go out on the next flush, nothing lost.
    useCommunityAuth.setState({ user: { consent_status: "granted" } as never });
    await flushAnalytics();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(lastCall(fetchFn).body.events[0].name).toBe("app_open");
  });

  it("drops the queue when the active account changes", async () => {
    const fetchFn = mockFetch();
    track("practice_completed");
    // Signing out and into another account must not carry the first account's
    // events over to upload under the second account's bearer token.
    accountScope.switchTo("alice");
    accountScope.switchTo(null);
    useCommunityAuth.setState({ token: "bobs-token" });
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("starts a new session when the active account changes", async () => {
    const fetchFn = mockFetch();
    track("app_open");
    await flushAnalytics();
    const before = lastCall(fetchFn).body.events[0].session_id;
    expect(before).toBeTruthy();

    // The classroom hand-off: A signs out, B signs in on the same iPad and
    // nothing restarts the process. session_id sits next to user_id server-side,
    // so one carried across the switch links the two children as one person.
    accountScope.switchTo("alice");
    track("app_open");
    await flushAnalytics();
    expect(lastCall(fetchFn).body.events[0].session_id).not.toBe(before);
    accountScope.switchTo(null);
  });

  it("clearAnalyticsQueue empties a pending queue", async () => {
    const fetchFn = mockFetch();
    track("app_open");
    clearAnalyticsQueue();
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("flushes a tracked event to /analytics/events", async () => {
    const fetchFn = mockFetch();
    track("app_open", { boot: 1 });
    await flushAnalytics();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const call = lastCall(fetchFn);
    expect(call.url).toMatch(/\/analytics\/events$/);
    expect(call.body.events).toHaveLength(1);
    expect(call.body.events[0].name).toBe("app_open");
    expect(call.body.events[0].props).toEqual({ boot: 1 });
  });

  it("attaches the bearer token when signed in", async () => {
    useCommunityAuth.setState({ token: "tok-123" });
    const fetchFn = mockFetch();
    track("practice_completed");
    await flushAnalytics();
    expect(lastCall(fetchFn).headers.Authorization).toBe("Bearer tok-123");
  });

  it("sends nothing while opted out, and drops anything pending", async () => {
    const fetchFn = mockFetch();
    // Queue something, then opt out before flushing.
    track("app_open");
    useAnalyticsPrefs.setState({ enabled: false });
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();
    // track() is now a hard no-op; re-enabling must not resurrect old events.
    track("score_recorded");
    useAnalyticsPrefs.setState({ enabled: true });
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("suppresses tracking for an under-13 pending-consent account", async () => {
    useCommunityAuth.setState({
      token: "tok",
      user: { consent_status: "pending" } as never,
    });
    const fetchFn = mockFetch();
    track("app_open");
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("suppresses tracking for an account the age gate never asked", async () => {
    const fetchFn = mockFetch();
    // "none" is every account made before the age gate became mandatory — every
    // pre-gate Google or Apple sign-in. Queued while anonymous, then one of those
    // signs in on this device: the flush-time gate has to hold it exactly as it
    // holds "pending", because the server will not attribute it either.
    track("app_open");
    useCommunityAuth.setState({
      token: "tok",
      user: { consent_status: "none" } as never,
    });
    await flushAnalytics();
    expect(fetchFn).not.toHaveBeenCalled();

    // And nothing new is queued to disk while that account is signed in — only the
    // anonymous event survives to be sent once a granted account takes over.
    track("practice_completed");
    useCommunityAuth.setState({ user: { consent_status: "granted" } as never });
    await flushAnalytics();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(lastCall(fetchFn).body.events.map((e) => e.name)).toEqual(["app_open"]);
  });

  it("puts the sign-out event on the wire before the session is torn down", async () => {
    accountScope.switchTo("carol");
    useCommunityAuth.setState({
      token: "tok",
      user: { consent_status: "granted" } as never,
    });
    const fetchFn = mockFetch();

    // What the Settings sign-out button does, in order. Everything after this
    // point is destructive: signOut() empties the queue synchronously, and the
    // logout call revokes the very token the batch is authenticated with.
    await trackSignOut();
    accountScope.switchTo(null);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const call = lastCall(fetchFn);
    expect(call.body.events[0].name).toBe("signout");
    expect(call.headers.Authorization).toBe("Bearer tok");
  });

  it("a flush waits for the drain in progress instead of returning early", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = vi.fn(async () => {
      await gate;
      return { ok: true, json: async () => ({ accepted: 1, skipped: 0 }) } as unknown as Response;
    });
    globalThis.fetch = fetchFn as unknown as typeof fetch;

    track("app_open");
    const first = flushAnalytics();
    await Promise.resolve(); // let the first drain get as far as the request

    // A caller that AWAITS a flush is asking for a drained queue — the sign-out
    // path sends its event and then destroys the queue. Told "someone else is
    // already flushing" and handed a promise that resolves at once, that await
    // means nothing and the event it was made for dies in the clear.
    track("signout");
    const second = flushAnalytics();
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(secondSettled).toBe(false);

    release();
    await Promise.all([first, second]);
    expect(secondSettled).toBe(true);
    expect(lastCall(fetchFn).body.events[0].name).toBe("signout");
  });

  it("keeps events tracked after a mid-request account switch, and sends them as that account", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = vi.fn(async () => {
      await gate;
      return { ok: true, json: async () => ({ accepted: 1, skipped: 0 }) } as unknown as Response;
    });
    globalThis.fetch = fetchFn as unknown as typeof fetch;

    // An anonymous event goes out on the visibility-change flush and sits on the
    // wire while the user finishes signing up.
    track("app_resume");
    const flush = flushAnalytics();
    await Promise.resolve(); // the anonymous batch is now in the request

    // signIn(): the scope switch clears the queue synchronously, the token lands,
    // and Welcome tracks the account's very first event onto the fresh queue.
    accountScope.switchTo("dave");
    useCommunityAuth.setState({
      token: "daves-token",
      user: { consent_status: "granted" } as never,
    });
    track("signup", { method: "email" });

    release();
    await flush;
    accountScope.switchTo(null);

    // The anonymous batch went out anonymously; the sign-up was neither dropped
    // as "already sent" nor posted with the headers the drain started with.
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [first, second] = fetchFn.mock.calls as unknown as [string, RequestInit][];
    const firstBody = JSON.parse(first[1].body as string) as FetchCall["body"];
    const secondBody = JSON.parse(second[1].body as string) as FetchCall["body"];
    expect(firstBody.events.map((e) => e.name)).toEqual(["app_resume"]);
    expect((first[1].headers as Record<string, string>).Authorization).toBeUndefined();
    expect(secondBody.events.map((e) => e.name)).toEqual(["signup"]);
    expect((second[1].headers as Record<string, string>).Authorization).toBe(
      "Bearer daves-token",
    );
  });

  it("stops uploading when the user opts out while a batch is in flight", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = vi.fn(async () => {
      await gate;
      return { ok: true, json: async () => ({ accepted: 1, skipped: 0 }) } as unknown as Response;
    });
    globalThis.fetch = fetchFn as unknown as typeof fetch;

    track("app_open");
    const flush = flushAnalytics();
    await Promise.resolve();
    // Opting out is a promise that nothing more leaves the device — including the
    // events already queued behind the batch on the wire.
    track("feature_opened", { feature: "tuner" });
    useAnalyticsPrefs.setState({ enabled: false });
    release();
    await flush;
    expect(fetchFn).toHaveBeenCalledTimes(1);

    useAnalyticsPrefs.setState({ enabled: true });
    await flushAnalytics();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("keeps events queued when the server errors, and resends next flush", async () => {
    const failing = mockFetch(false);
    track("feature_opened", { feature: "tuner" });
    await flushAnalytics();
    expect(failing).toHaveBeenCalledTimes(1); // attempted, but server said no

    const ok = mockFetch(true);
    await flushAnalytics();
    expect(ok).toHaveBeenCalledTimes(1); // the same event is retried
    expect(lastCall(ok).body.events[0].name).toBe("feature_opened");
  });
});
