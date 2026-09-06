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
 *  2. Consent — a signed-in under-13 account awaiting parental consent is never
 *     tracked (the server drops these too; this just avoids the round-trip).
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

/** A signed-in under-13 account whose parental consent is still pending. */
function consentPending(): boolean {
  const user = useCommunityAuth.getState().user as { consent_status?: string } | null;
  return user?.consent_status === "pending";
}

/** Record an event. No-op when analytics is off or consent is pending. */
export function track(name: AnalyticsEvent, props?: EventProps): void {
  try {
    if (!useAnalyticsPrefs.getState().enabled) return;
    if (consentPending()) return;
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

let flushing = false;

/**
 * Send queued events to the backend, oldest first, in batches. Safe to call
 * often: it early-returns when there's nothing to send, when offline, when
 * opted out, or when the base URL would leak over cleartext. Failures keep the
 * queue intact for the next attempt.
 */
export async function flushAnalytics(): Promise<void> {
  if (flushing) return;
  if (!useAnalyticsPrefs.getState().enabled) {
    // Opted out after queuing — drop anything pending.
    if (queue.length) {
      queue = [];
      saveQueue(queue);
    }
    return;
  }
  // Consent is re-checked HERE, not only at enqueue: a queue built while consent
  // stood can still be sitting there when the account's consent_status goes back
  // to "pending" (a re-prompt, or a fresh under-13 account on this device). Hold
  // rather than drop — the events are legitimately queued and consent may yet be
  // granted; a real account change clears the queue outright (see below).
  if (consentPending()) return;
  if (!queue.length) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  if (isCleartextBase()) return; // wait for an HTTPS (or local) base

  flushing = true;
  try {
    const token = useCommunityAuth.getState().token;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;

    // Drain in batches; stop on the first failure so we don't lose events.
    while (queue.length) {
      const batch = queue.slice(0, MAX_BATCH);
      const res = await fetch(`${apiBaseUrl()}/analytics/events`, {
        method: "POST",
        headers,
        body: JSON.stringify({ events: batch }),
      });
      if (!res.ok) break;
      queue = queue.slice(batch.length);
      saveQueue(queue);
    }
  } catch {
    /* offline / unreachable — try again next flush */
  } finally {
    flushing = false;
  }
}

/**
 * Drop anything still queued. The queue is deliberately NOT account-scoped — it
 * is one device-wide buffer — so when the active account changes, whatever is in
 * it belongs to the account that just left, and flushAnalytics would upload it
 * under the NEXT account's bearer token. Signing out does not flush first: the
 * token is already gone by then, so there is nothing to send it with. Losing a
 * few unsent events is the same trade the opt-out path already makes.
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

/** Test-only: reset module state between cases. */
export function __resetAnalyticsForTest(): void {
  queue = [];
  saveQueue(queue);
  flushing = false;
  sessionId = newSessionId();
}
