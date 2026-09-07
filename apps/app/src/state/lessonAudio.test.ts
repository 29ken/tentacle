/**
 * The one promise this store has to keep.
 *
 * Everything else here may degrade quietly — a missing recording just hides the
 * player. But the caller writes a "You have an unfinished lesson … 70.0 MB" marker
 * on the strength of a successful save, and offers a Finish processing button
 * against it. A quota abort that resolved like a success wrote that marker for
 * audio that was never stored, so the only thing the button could ever say was
 * "That recording is no longer on this device" — for a lesson that cannot be
 * recorded again.
 *
 * Uses a stand-in for IndexedDB (vitest runs in Node) with only the calls
 * saveLessonAudio makes: open, one read-write transaction, one put.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { saveLessonAudio } from "./lessonAudio.ts";

/** `outcome` is which of the transaction's three endings fires. */
function fakeIndexedDb(outcome: "complete" | "abort" | "error") {
  const puts: unknown[] = [];
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const tx: Record<string, unknown> = {
        objectStore: () => ({ put: (v: unknown) => void puts.push(v) }),
      };
      setTimeout(() => (tx[`on${outcome}`] as (() => void) | undefined)?.(), 0);
      return tx;
    },
    close: () => {},
  };
  return {
    puts,
    idb: {
      open() {
        const req: Record<string, unknown> = { result: db };
        setTimeout(() => (req.onsuccess as (() => void) | undefined)?.(), 0);
        return req;
      },
    },
  };
}

const blob = () => new Blob(["audio"], { type: "audio/mp4" });

afterEach(() => vi.unstubAllGlobals());

describe("saveLessonAudio", () => {
  it("resolves once the write has landed", async () => {
    const { puts, idb } = fakeIndexedDb("complete");
    vi.stubGlobal("indexedDB", idb);
    await expect(saveLessonAudio("l1", blob())).resolves.toBeUndefined();
    expect(puts).toHaveLength(1);
  });

  it("reports a quota abort instead of resolving like a success", async () => {
    // A device near its storage limit aborts the transaction rather than throwing,
    // which is exactly why this used to look indistinguishable from a saved file.
    const { idb } = fakeIndexedDb("abort");
    vi.stubGlobal("indexedDB", idb);
    await expect(saveLessonAudio("l1", blob())).rejects.toThrow(/could not be stored/);
  });

  it("reports a failed transaction too", async () => {
    const { idb } = fakeIndexedDb("error");
    vi.stubGlobal("indexedDB", idb);
    await expect(saveLessonAudio("l1", blob())).rejects.toThrow(/could not be stored/);
  });

  it("reports storage that isn't there at all (private mode, older WebView)", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(saveLessonAudio("l1", blob())).rejects.toThrow(/unavailable/);
  });
});
