/**
 * Every API request has to be able to give up.
 *
 * The app is offline-tolerant only because fetch REJECTS when the server can't be
 * reached: that rejection increments the two-strike counter, raises the OfflineBar
 * and lets the caller show an error. A captive portal (school, hotel) does not
 * reject — it accepts the connection and answers nothing — so with no deadline of
 * its own the app kept a spinner up, kept `online: true`, and could not even be
 * rescued by useConnectivityWatchdog, which only probes while ALREADY offline.
 *
 * Both shared helpers are covered here because both were missing it, and both feed
 * the same connectivity state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn(async () => "tok") }));
// The scan client reaches for the native download first; here there is no shell, so the
// web route (the fetch under test) is the one it takes.
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Cache: "CACHE" }, Filesystem: {} }));

import { api, REQUEST_TIMEOUT_MS, UPLOAD_TIMEOUT_MS } from "./client.ts";
import { community } from "./community.ts";
import { deleteImport, importScore, listImports } from "./imports.ts";
import { deleteMarks, fetchMarkIndex, fetchMarks, pushMarks } from "./marks.ts";
import { SCAN_TRANSFER_TIMEOUT_MS, deleteScan, fetchScan, listScans, uploadScan } from "./scans.ts";
import { fetchShelf, pushShelf } from "./shelf.ts";
import { useConnectivity } from "../state/useConnectivity.ts";

/** A server that accepts the connection and then says nothing at all, ever. */
function blackHole() {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal("fetch", (_url: unknown, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
    });
  });
  return signals;
}

beforeEach(() => {
  vi.useFakeTimers();
  useConnectivity.setState({ online: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("api/client request", () => {
  it("gives a plain request a deadline", async () => {
    const signals = blackHole();
    const pending = api.searchLibrary("bach").catch(() => "gave up");
    expect(signals[0]).toBeInstanceOf(AbortSignal);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await pending).toBe("gave up");
  });

  it("reports a server that never answered as one we can't reach", async () => {
    // Not as a raw AbortError: the message is what the UI shows, and the branch it
    // lands in is what counts towards the offline debounce.
    blackHole();
    const failed = api.searchLibrary("bach").catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await failed).toMatch(/Can't reach the practice server/);
  });

  it("raises the OfflineBar once a second request also hangs", async () => {
    blackHole();
    const a = api.searchLibrary("bach").catch(() => null);
    const b = api.searchLibrary("mozart").catch(() => null);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await Promise.all([a, b]);
    expect(useConnectivity.getState().online).toBe(false);
  });

  it("lets an upload run long before giving up on it", async () => {
    // An /analyze POST carries a whole take over school Wi-Fi and then waits on the
    // server's DSP. That is minutes of honest work, not a stall — but still bounded.
    blackHole();
    const audio = new File([new Uint8Array([1, 2, 3])], "take.webm", { type: "audio/webm" });
    const pending = api.analyze(audio, "builtin:minuet_g").catch(() => "gave up");

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1_000);
    expect(await Promise.race([pending, Promise.resolve("still going")])).toBe("still going");

    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS);
    expect(await pending).toBe("gave up");
  });

  it("leaves a caller that brought its own signal in charge", async () => {
    // The stale-search cancellations own their own lifetime; a second deadline on
    // top would abort a search the caller still wanted.
    const signals = blackHole();
    const ctrl = new AbortController();
    const pending = api.searchLibrary("bach", 1, 20, undefined, "relevance", undefined, ctrl.signal)
      .catch(() => "aborted");
    expect(signals[0]).toBe(ctrl.signal);

    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS * 2);
    expect(await Promise.race([pending, Promise.resolve("still going")])).toBe("still going");
    ctrl.abort();
    expect(await pending).toBe("aborted");
  });
});

describe("api/community requestOnce", () => {
  it("gives a community request a deadline too", async () => {
    // usePracticeSync's restore waits on this one; without a deadline the whole
    // session's practice snapshot was never pushed, silently.
    const signals = blackHole();
    const pending = community.getState("tok").catch(() => "gave up");
    expect(signals[0]).toBeInstanceOf(AbortSignal);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await pending).toBe("gave up");
  });

  it("reports it as unreachable, so the OfflineBar can follow", async () => {
    blackHole();
    const a = community.getState("tok").catch((e: Error) => e.message);
    const b = community.getState("tok").catch(() => null);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await b;
    expect(await a).toMatch(/Can't reach the practice server/);
    expect(useConnectivity.getState().online).toBe(false);
  });
});

describe("api/marks", () => {
  // Raw fetches, not `request()`, so none of the above reached them. The store flushes
  // the score being left before it reads the next, so a push that never returned held
  // the next score in `loading` with no pen — for good, on a captive portal.
  it("gives the push a deadline, so opening the next score cannot wait for ever", async () => {
    const signals = blackHole();
    const pending = pushMarks("s1", "{}", 3, 2);
    await vi.advanceTimersByTimeAsync(0); // past the token read
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS);
    expect(await pending).toBe(false); // the soft failure: the device still holds the document
  });

  it("gives every read and the delete a deadline too", async () => {
    const signals = blackHole();
    const reads = [fetchMarks("s1"), fetchMarkIndex(), deleteMarks("s1")];
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(3);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await Promise.all(reads)).toEqual([null, [], false]);
  });
});

describe("api/shelf", () => {
  // The age line clears on the 2xx of the push its button makes, so a push with no
  // deadline left the line up for good on a captive portal, every later tap queued
  // behind the first.
  it("gives the push the upload ceiling and the read the plain one", async () => {
    const signals = blackHole();
    const push = pushShelf("{}", 3);
    const read = fetchShelf();
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await read).toBeNull();
    expect(await Promise.race([push, Promise.resolve("still going")])).toBe("still going");

    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS);
    expect(await push).toBe(false); // soft: the next change pushes again
  });
});

describe("api/imports", () => {
  it("gives the import the upload ceiling and says the server was unreachable", async () => {
    // The import sheet shows this message on its error line; a raw DOMException's text
    // is not written for that, and the shared helper's wording is the one translated.
    blackHole();
    const pending = importScore(new File(["<score-partwise/>"], "s.musicxml")).catch(
      (e: Error) => e.message,
    );
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1_000);
    expect(await Promise.race([pending, Promise.resolve("still going")])).toBe("still going");
    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS);
    expect(await pending).toMatch(/Can't reach the practice server/);
  });

  it("gives the list and the delete a deadline too", async () => {
    const signals = blackHole();
    const list = listImports();
    const del = deleteImport("abc").catch(() => "gave up");
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await list).toEqual([]);
    expect(await del).toBe("gave up");
  });
});

describe("api/scans", () => {
  it("lets a scan's bytes move for longer than the server reads them, then gives up", async () => {
    // The server reads a scan PUT for up to 180 s before it stores it. A client ceiling
    // at exactly that would abandon uploads the server was about to accept, so the
    // transfer ceiling sits past it — and no further than the store and the answer need.
    expect(SCAN_TRANSFER_TIMEOUT_MS).toBeGreaterThan(UPLOAD_TIMEOUT_MS);
    expect(SCAN_TRANSFER_TIMEOUT_MS).toBeLessThanOrEqual(UPLOAD_TIMEOUT_MS + 60_000);

    const signals = blackHole();
    const up = uploadScan("scan-1", new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    const down = fetchScan("scan-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);

    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS);
    expect(await Promise.race([up, Promise.resolve("still going")])).toBe("still going");
    expect(await Promise.race([down, Promise.resolve("still going")])).toBe("still going");

    await vi.advanceTimersByTimeAsync(SCAN_TRANSFER_TIMEOUT_MS - UPLOAD_TIMEOUT_MS);
    expect(await up).toBe("failed"); // the next sweep retries
    expect(await down).toBeNull(); // the library's "fetching" spinner comes down
  });

  it("gives the index and the delete the plain deadline", async () => {
    const signals = blackHole();
    const reads = [listScans(), deleteScan("scan-1")];
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await Promise.all(reads)).toEqual([null, false]);
  });
});
