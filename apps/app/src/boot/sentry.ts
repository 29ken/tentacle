/**
 * Crash reporting (Sentry). Completely inert unless VITE_SENTRY_DSN is set, so dev
 * and DSN-less builds send nothing. The SDK is dynamically imported only when a DSN
 * exists, so it stays out of the bundle entirely when disabled.
 */
type SentryModule = typeof import("@sentry/react");

let sentry: SentryModule | null = null;
let initStarted = false;

/** Start crash reporting. Call once at boot; no-ops without a DSN. */
export async function initSentry(): Promise<void> {
  if (initStarted) return;
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  initStarted = true;
  try {
    const S = await import("@sentry/react");
    S.init({
      dsn,
      environment: import.meta.env.MODE,
      // Errors only — no performance traces or session replay (lighter + more private).
      tracesSampleRate: 0,
      // Don't attach IP / cookies by default.
      sendDefaultPii: false,
    });
    sentry = S;
  } catch {
    /* monitoring must never break the app */
  }
}

/** Report a caught error (e.g. from the ErrorBoundary). No-op when disabled. */
export function reportError(error: unknown, context?: Record<string, unknown>): void {
  try {
    sentry?.captureException(error, context ? { extra: context } : undefined);
  } catch {
    /* ignore */
  }
}
