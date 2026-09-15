/**
 * First-party product analytics — the client half.
 *
 * `track(name, props?)` records a coarse, non-PII behavioural event into a
 * guarded-localStorage queue; a periodic flush (see useAnalytics) batches the
 * queue up to our own `/analytics/events` endpoint. No third-party SDK is
 * involved — events go only to the Tentacle backend.
 *
 * Three hard gates keep this honest:
 *  1. Opt-out — if the user switched analytics off, track() is a no-op.
 *  2. Consent — a signed-in account is tracked only once the age gate has said
 *     "granted", which covers both the under-13 waiting on a parent and the
 *     accounts created before the gate existed, whose age nobody ever
 *     established (the server refuses both; this keeps them off the device's
 *     disk and off the wire in the first place).
 *  3. Cleartext — events are not POSTed over http:// to a non-local host (same
 *     rule the API client applies to the bearer token), so they wait for HTTPS.
 */
import { Capacitor } from "@capacitor/core";
import { apiBaseUrl, isCleartextBase } from "../api/client.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useAnalyticsPrefs } from "../state/useAnalyticsPrefs.ts";
import { canStore } from "../state/canStore.ts";
import { accountScope } from "../state/accountScope.ts";

/** The events worth measuring. Must stay a subset of the server's allow-list. */
export type AnalyticsEvent =
  | "app_open"
  | "app_resume"
  | "signup"
  | "signin"
  | "signout"
  | "onboarding_completed"
  | "practice_started"
  | "practice_completed"
  | "score_recorded"
  | "feature_opened"
  | "library_searched"
  | "piece_opened"
  | "community_post_created";

/** Coarse, scalar-only properties (no PII, no free text beyond short labels). */
export type EventProps = Record<string, string | number | boolean>;

interface QueuedEvent {
  name: AnalyticsEvent;
  props?: EventProps;
  session_id: string;
  platform: string;
  app_version: string;
  client_ts: string;
}

const QUEUE_KEY = "tentacle.analytics.queue";
const MAX_QUEUE = 500; // hard cap so a long offline stretch can't grow unbounded
const MAX_BATCH = 100; // mirror the server's per-request cap

/**
 * A random id for the current analytics session, so anonymous sessions are still
 * countable. Not per app LAUNCH: it is stored next to user_id server-side, so an
 * id that outlived an account change would join two accounts on a shared device
 * (see the accountScope hook below). Re-minted there instead.
 */
let sessionId = newSessionId();

function newSessionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `s-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function platform(): string {
  try {
    return Capacitor.getPlatform();
  } catch {
    return "web";
  }
}

function appVersion(): string {
  try {
    return (import.meta.env.VITE_APP_VERSION as string | undefined) ?? "";
  } catch {
    return "";
  }
}

function loadQueue(): QueuedEvent[] {
  if (!canStore()) return [];
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(q: QueuedEvent[]): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  } catch {
    /* quota — the in-memory flush still drains this session */
  }
}

// In-memory mirror of the persisted queue, so callers needn't hit storage each time.
let queue: QueuedEvent[] = loadQueue();

/**
 * May we record events attributed to the account that is signed in? Anonymous
 * (nobody signed in) is the pre-signup funnel and stays measurable.
 *
 * Only "granted" passes, which is the same door the server keeps. Suppressing
 * just "pending" let through "none" — the state of every account created before
 * the age gate became mandatory, so every pre-gate Google or Apple sign-in — and
 * that cohort's behaviour was queued into localStorage and POSTed with their
 * session token to a server that answers 200 and stores nothing. The data sat on
 * the device and went over the wire for accounts whose age was never
 * established, and the cohort's telemetry still read zero.
 *
 * A missing field means an older server that has no verdict to give: fail closed
 * rather than assume an adult. Losing a little telemetry is the cheap side of
 * that trade — the other side is behavioural data about a child.
 */
function mayAttribute(): boolean {
  const user = useCommunityAuth.getState().user as { consent_status?: string } | null;
  return user == null || user.consent_status === "granted";
}

/** Record an event. No-op when analytics is off or the account may not be attributed. */
export function track(name: AnalyticsEvent, props?: EventProps): void {
  try {
    if (!useAnalyticsPrefs.getState().enabled) return;
    if (!mayAttribute()) return;
    queue.push({
      name,
      props,
      session_id: sessionId,
      platform: platform(),
      app_version: appVersion(),
      client_ts: new Date().toISOString(),
    });
    if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
    saveQueue(queue);
  } catch {
    /* analytics must never break a user flow */
  }
}

/**
 * The drain in progress, if there is one. A second caller CHAINS onto it instead
 * of being turned away, because "someone else is already flushing" is not an
 * answer a caller who awaits the flush can act on: the sign-out path sends its
 * event and then destroys the queue, so an early return there would lose exactly
 * the event it asked to send. Chained rather than run in parallel — two drains at
 * once would both slice the same batch off the front and upload it twice.
 */
let inFlight: Promise<void> | null = null;

/**
 * A request that never settles would hang whoever awaited the flush — the sign-out
 * button waits on one — so every batch gets a deadline. Analytics is best-effort
 * and an abandoned batch simply stays queued for the next attempt.
 */
const REQUEST_TIMEOUT_MS = 8000;

/**
 * Send queued events to the backend, oldest first, in batches. Safe to call
 * often: it early-returns when there's nothing to send, when offline, when
 * opted out, or when the base URL would leak over cleartext. Failures keep the
 * queue intact for the next attempt. The returned promise settles only once the
 * queue has actually been drained (or the attempt has given up on it).
 */
export function flushAnalytics(): Promise<void> {
  const previous = inFlight;
  const run = (async () => {
    if (previous) await previous;
    await drainQueue();
  })().catch(() => {
    // Analytics must never break a user flow, and a rejected run must not
    // poison every caller that later chains onto it.
  });
  inFlight = run;
  void run.finally(() => {
    if (inFlight === run) inFlight = null;
  });
  return run;
}

async function drainQueue(): Promise<void> {
  // Every gate, and the bearer token, is evaluated PER BATCH rather than once per
  // drain. A batch can sit on the wire for eight seconds, and the module state it
  // was read from does not hold still for that long: a sign-in replaces the queue
  // (clearAnalyticsQueue, via accountScope) and then tracks its `signup`; a 401
  // strike signs one account out and a one-tap signs another in inside the same
  // window. Headers read once at the top would send the second account's first
  // events under the first account's token, and an opt-out mid-drain would keep
  // uploading until the queue ran dry.
  try {
    for (;;) {
      if (!useAnalyticsPrefs.getState().enabled) {
        // Opted out after queuing — drop anything pending.
        if (queue.length) {
          queue = [];
          saveQueue(queue);
        }
        return;
      }
      // Consent is re-checked HERE, not only at enqueue: a queue built while
      // consent stood can still be sitting there once the account's verdict is no
      // longer "granted" — a re-prompt, a fresh under-13 account on this device,
      // or an anonymous queue whose device has since signed into a never-age-gated
      // account. Hold rather than drop — the events are legitimately queued and
      // consent may yet be granted; a real account change clears the queue
      // outright (see below).
      if (!mayAttribute()) return;
      if (!queue.length) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (isCleartextBase()) return; // wait for an HTTPS (or local) base

      const token = useCommunityAuth.getState().token;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      const batch = queue.slice(0, MAX_BATCH);
      const abort = new AbortController();
      const deadline = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(`${apiBaseUrl()}/analytics/events`, {
          method: "POST",
          headers,
          body: JSON.stringify({ events: batch }),
          signal: abort.signal,
        });
      } finally {
        clearTimeout(deadline);
      }
      // Stop on the first failure so we don't lose events.
      if (!res.ok) return;
      // Remove what was sent by IDENTITY, not by count. `queue` may no longer be
      // the array the batch was cut from — a clear during the request swapped in
      // an empty one, and whatever was tracked since sits at its head. Slicing
      // `batch.length` entries off THAT would discard never-sent events (a
      // sign-in's `signup` among them) as though they had gone out.
      const sent = new Set(batch);
      queue = queue.filter((e) => !sent.has(e));
      saveQueue(queue);
    }
  } catch {
    /* offline / unreachable / timed out — try again next flush */
  }
}

/**
 * Drop anything still queued. The queue is deliberately NOT account-scoped — it
 * is one device-wide buffer — so when the active account changes, whatever is in
 * it belongs to the account that just left, and flushAnalytics would upload it
 * under the NEXT account's bearer token. Anything the departing account still
 * wanted on the wire has to have been flushed BEFORE the switch (see
 * trackSignOut); by the time this runs the token is gone. Losing a few unsent
 * events is the same trade the opt-out path already makes.
 */
export function clearAnalyticsQueue(): void {
  if (!queue.length) return;
  queue = [];
  saveQueue(queue);
}

// Fires on sign-in, sign-out and account switch, and only on a real scope change
// (switchTo early-returns when the owner is unchanged), so a relaunch keeps the
// offline queue intact. The queue holds no per-account state to re-read or merge,
// so reload() clears and absorbAnon() is a no-op.
accountScope.register({
  reload: () => {
    clearAnalyticsQueue();
    // The session belongs to the account too. Nothing restarts the process on a
    // classroom hand-off (A signs out, B signs in on the same iPad), so a session
    // id carried across it would sit beside both user_ids in the events table —
    // one GROUP BY session_id links two children as the same person. Start fresh.
    sessionId = newSessionId();
  },
  absorbAnon: () => {},
});

/**
 * Record the sign-out and get it on the wire while the session still exists.
 *
 * Both halves matter and both are about timing. Signing out clears the queue
 * synchronously (see clearAnalyticsQueue), so an event merely queued on the way
 * past is destroyed microseconds later and never recorded at all, however
 * confidently the allow-lists on both sides claim the event is measured. And the
 * flush has to happen before the session is revoked: the ingest endpoint treats
 * an unknown bearer token as anonymous rather than refusing it, so a batch sent
 * afterwards would land with no account attached and pad the anonymous bucket.
 *
 * Callers must therefore await this BEFORE logging out, not after.
 */
export async function trackSignOut(): Promise<void> {
  track("signout");
  await flushAnalytics();
}

/** Test-only: reset module state between cases. */
export function __resetAnalyticsForTest(): void {
  queue = [];
  saveQueue(queue);
  inFlight = null;
  sessionId = newSessionId();
}
