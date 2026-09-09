import { afterEach, expect, it, vi } from "vitest";

/**
 * Two things the crash reporter has to get right to be worth having: it must cover
 * the boot window it is itself still loading in (the crash a broken build produces
 * happens there), and it must not carry a child's data out alongside the stack.
 *
 * The module latches its Sentry handle at module scope, so each case stubs the SDK
 * and a minimal window, then imports it fresh.
 */
const { sdk } = vi.hoisted(() => ({ sdk: { init: vi.fn(), captureException: vi.fn() } }));
vi.mock("@sentry/react", () => sdk);

type Handler = (e: unknown) => void;

/** A window with just the listener pair, plus a handle on what got registered. */
function stubWindow(): Record<string, Handler[]> {
  const on: Record<string, Handler[]> = {};
  vi.stubGlobal("window", {
    addEventListener(t: string, h: Handler) {
      (on[t] ??= []).push(h);
    },
    removeEventListener(t: string, h: Handler) {
      on[t] = (on[t] ?? []).filter((x) => x !== h);
    },
  });
  return on;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("does nothing at all without a DSN", async () => {
  const on = stubWindow();
  const { initSentry } = await import("./sentry.ts");
  await initSentry();
  expect(sdk.init).not.toHaveBeenCalled();
  expect(on.error).toBeUndefined();
});

it("reports a crash thrown while the SDK is still loading", async () => {
  vi.stubEnv("VITE_SENTRY_DSN", "https://key@sentry.invalid/1");
  const on = stubWindow();
  const { initSentry } = await import("./sentry.ts");

  const started = initSentry(); // the dynamic import has not resolved yet
  const boom = new Error("boot blew up");
  on.error.forEach((h) => h({ error: boom }));
  await started;

  expect(sdk.captureException).toHaveBeenCalledWith(boom, undefined);
  expect(on.error).toHaveLength(0); // handed over, then unhooked
});

it("strips identity and URL query out of what it sends", async () => {
  vi.stubEnv("VITE_SENTRY_DSN", "https://key@sentry.invalid/1");
  stubWindow();
  const { initSentry } = await import("./sentry.ts");
  await initSentry();

  const opts = sdk.init.mock.calls[0][0] as {
    beforeSend: (e: Record<string, unknown>) => Record<string, unknown>;
    beforeBreadcrumb: (c: Record<string, unknown>) => unknown;
  };
  const event = opts.beforeSend({
    user: { id: "u1", email: "child@example.com" },
    request: { url: "capacitor://localhost/index.html?token=abc#/library" },
    breadcrumbs: [{ category: "fetch", data: { url: "https://api/library/search?q=Ada" } }],
  });

  expect(event.user).toBeUndefined();
  expect((event.request as { url: string }).url).toBe("capacitor://localhost/index.html");
  expect((event.breadcrumbs as { data: { url: string } }[])[0].data.url).toBe(
    "https://api/library/search",
  );
  // A console crumb replays whatever the app logged, verbatim — dropped outright.
  expect(opts.beforeBreadcrumb({ category: "console", message: "hi" })).toBeNull();
  expect(opts.beforeBreadcrumb({ category: "xhr", data: { url: "https://a/b?t=1" } })).toEqual({
    category: "xhr",
    data: { url: "https://a/b" },
  });
});

it("templates the names and ids that ride in the PATH", async () => {
  // Half the community API carries the identifier in the path, where trimming
  // the query string cannot reach it: approving a pending class member sends a
  // child's username and their class id, and it rides along on the breadcrumbs
  // of every exception captured in the minutes after.
  vi.stubEnv("VITE_SENTRY_DSN", "https://key@sentry.invalid/1");
  stubWindow();
  const { initSentry } = await import("./sentry.ts");
  await initSentry();
  const opts = sdk.init.mock.calls[0][0] as {
    beforeBreadcrumb: (c: Record<string, unknown>) => { data: { url: string } };
  };
  const scrub = (url: string) => opts.beforeBreadcrumb({ category: "fetch", data: { url } }).data.url;

  expect(scrub("https://api.jointentacle.com/v1/community/classrooms/12/members/lily-h/approve")).toBe(
    "https://api.jointentacle.com/v1/community/classrooms/:id/members/:id/approve",
  );
  expect(scrub("https://api/v1/community/users/lily-h/followers")).toBe(
    "https://api/v1/community/users/:id/followers",
  );
  expect(scrub("https://api/v1/community/studios/lily-h/heartbeat")).toBe(
    "https://api/v1/community/studios/:id/heartbeat",
  );
  // …while a route that names nobody keeps the only content it has.
  expect(scrub("https://api/v1/library/search?q=Ada")).toBe("https://api/v1/library/search");
  expect(scrub("capacitor://localhost/index.html")).toBe("capacitor://localhost/index.html");
});
