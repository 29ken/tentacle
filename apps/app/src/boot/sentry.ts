/**
 * Crash reporting (Sentry). Completely inert unless VITE_SENTRY_DSN is set, so dev
 * and DSN-less builds send nothing. The SDK is dynamically imported only when a DSN
 * exists, so it stays out of the bundle entirely when disabled.
 */
type SentryModule = typeof import("@sentry/react");

let sentry: SentryModule | null = null;
let initStarted = false;

/** Anything thrown while the SDK is still being fetched, kept until it arrives. */
const early: unknown[] = [];
const latchError = (e: ErrorEvent) => void early.push(e.error ?? e.message);
const latchRejection = (e: PromiseRejectionEvent) => void early.push(e.reason);

/**
 * Path segments after which the NEXT segment names a person or one of their
 * things rather than a route: `/community/users/<username>`,
 * `/community/classrooms/<id>/members/<username>/approve`,
 * `/community/studios/<username>/join`. Taken from the templates in api/*.ts.
 *
 * Route words like `/library/search` are deliberately not in here — templating
 * those would cost the breadcrumb its only useful content.
 */
const NAMES_SOMEONE =
  /\/(users|studios|members|classrooms|posts|imports|repertoire|recommendations|process)\/[^/]+/g;

/** A URL with everything identifying taken out: the query and fragment (a search
 *  term, a signed CDN link, a token), and the path segments that carry a name or
 *  an id. The users here are children, and a breadcrumb reaches the error backend
 *  on every captured exception — so a route has to arrive as its template, not as
 *  the one a particular child walked. Anything that isn't a string is handed back
 *  untouched; the SDK fills these slots, so it may well be undefined. */
function scrubUrl(url: unknown): unknown {
  if (typeof url !== "string") return url;
  const cut = url.search(/[?#]/);
  const path = cut === -1 ? url : url.slice(0, cut);
  // …and then anything left that is a bare number, which is how class, post and
  // assignment ids ride when they are not behind one of the words above.
  return path.replace(NAMES_SOMEONE, "/$1/:id").replace(/\/\d+(?=\/|$)/g, "/:id");
}

/** Start crash reporting. Call once at boot; no-ops without a DSN. */
export async function initSentry(): Promise<void> {
  if (initStarted) return;
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  initStarted = true;
  // The import is a network fetch, and a crash during boot — the one a broken build
  // produces — happens inside it, when Sentry's own global handlers aren't installed
  // yet. Hold anything thrown in that window and hand it over below.
  window.addEventListener("error", latchError);
  window.addEventListener("unhandledrejection", latchRejection);
  try {
    const S = await import("@sentry/react");
    S.init({
      dsn,
      environment: import.meta.env.MODE,
      // Errors only — no performance traces or session replay (lighter + more private).
      tracesSampleRate: 0,
      // Don't attach IP / cookies by default.
      sendDefaultPii: false,
      // sendDefaultPii only covers what the SDK adds ABOUT the request. The app's own
      // users are children, so also drop the identity slot and strip query strings off
      // every URL the SDK collected on the way here.
      beforeSend(event) {
        delete event.user;
        if (event.request) event.request.url = scrubUrl(event.request.url) as string;
        for (const b of event.breadcrumbs ?? []) {
          if (b.data?.url) b.data.url = scrubUrl(b.data.url);
        }
        return event;
      },
      // A console breadcrumb replays whatever the app logged, verbatim — the one
      // default crumb that carries payloads rather than just shapes.
      beforeBreadcrumb(crumb) {
        if (crumb.category === "console") return null;
        if (crumb.data?.url) crumb.data.url = scrubUrl(crumb.data.url);
        return crumb;
      },
    });
    sentry = S;
  } catch {
    /* monitoring must never break the app */
  } finally {
    window.removeEventListener("error", latchError);
    window.removeEventListener("unhandledrejection", latchRejection);
  }
  for (const e of early) reportError(e);
  early.length = 0;
}

/** Report a caught error (e.g. from the ErrorBoundary). No-op when disabled. */
export function reportError(error: unknown, context?: Record<string, unknown>): void {
  try {
    sentry?.captureException(error, context ? { extra: context } : undefined);
  } catch {
    /* ignore */
  }
}
