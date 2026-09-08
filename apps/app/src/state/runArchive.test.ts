import { afterEach, describe, expect, it, vi } from "vitest";

import { accountScope } from "./accountScope.ts";
import type { PracticeRun } from "./history.ts";
import { archiveRuns, preferRicher } from "./runArchive.ts";

/**
 * The IndexedDB plumbing degrades to a no-op under vitest (no `indexedDB`),
 * matching state/lessonAudio — so what's tested here is the one rule that would
 * silently defeat the whole archive if it were wrong: detail must never be
 * downgraded. The working set strips detail past MAX_DETAILED and then re-feeds
 * those runs on every sync merge; if a detail-less copy overwrote the archived
 * one, the archive would decay into the same lossy list it exists to outlive.
 */
function run(over: Partial<PracticeRun> = {}): PracticeRun {
  return {
    id: "r1",
    key: "builtin:test",
    title: "Test",
    date: "2026-07-19T10:00:00.000Z",
    kind: "live",
    overall: 90,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
    ...over,
  };
}

const DETAIL = { notes: [], sheetKey: "k1" } as unknown as PracticeRun["detail"];

describe("preferRicher", () => {
  it("keeps archived detail when the incoming copy has none", () => {
    const stored = run({ detail: DETAIL });
    const incoming = run({ overall: 91 });
    const merged = preferRicher(stored, incoming);
    expect(merged.detail).toBe(DETAIL); // detail survives
    expect(merged.overall).toBe(91); // ...but fresher fields still win
  });

  it("takes the incoming detail when it has one", () => {
    const fresher = { notes: [], sheetKey: "k2" } as unknown as PracticeRun["detail"];
    const merged = preferRicher(run({ detail: DETAIL }), run({ detail: fresher }));
    expect(merged.detail).toBe(fresher);
  });

  it("is a no-op when neither side has detail", () => {
    const incoming = run();
    expect(preferRicher(run(), incoming)).toBe(incoming);
  });

  it("accepts detail arriving for a run archived without it", () => {
    const merged = preferRicher(run(), run({ detail: DETAIL }));
    expect(merged.detail).toBe(DETAIL);
  });

  it("keeps an archived note when the incoming copy predates it", () => {
    // The sync/merge path re-feeds runs from a device (or an account backup)
    // that never saw the note; the archive must not be talked out of it.
    const stored = run({ note: "third finger flat on the shift" });
    const merged = preferRicher(stored, run({ overall: 91 }));
    expect(merged.note).toBe("third finger flat on the shift");
    expect(merged.overall).toBe(91);
  });

  it("takes a rewritten note from the incoming copy", () => {
    const merged = preferRicher(run({ note: "old" }), run({ note: "rewritten" }));
    expect(merged.note).toBe("rewritten");
  });

  it("survives a strip/re-merge cycle without losing detail or the note", () => {
    // What actually happens: run is archived with detail, the display cache
    // ages it past MAX_DETAILED and drops `detail`, then a sync merge re-feeds
    // the stripped copy back to the archive.
    let archived = run({ detail: DETAIL, note: "keep me" });
    for (let i = 0; i < 5; i++) {
      const { detail: _dropped, note: _alsoDropped, ...stripped } = archived;
      archived = preferRicher(archived, stripped as PracticeRun);
    }
    expect(archived.detail).toBe(DETAIL);
    expect(archived.note).toBe("keep me");
  });
});

/**
 * Which ACCOUNT a row is filed under, when the scope moves while IndexedDB is
 * still opening.
 *
 * Needs a stand-in for IndexedDB (vitest runs in Node), and only the handful of
 * calls archiveRuns makes: open a database, one read-write transaction over the
 * runs and bests stores, a get and a put in each. The stand-in's `open` answers on
 * a later turn on purpose — that gap is the whole subject, because openDb is not
 * memoised, so every archive call really does have one in front of it.
 */
function fakeIndexedDb() {
  const rows = new Map<string, Record<string, unknown>>();
  const store = (name: string) => ({
    get(key: unknown[]) {
      const req: Record<string, unknown> = { result: rows.get(`${name}:${JSON.stringify(key)}`) };
      queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
      return req;
    },
    put(value: Record<string, unknown>) {
      const key = name === "runs" ? [value._owner, value.id] : [value._owner, value.key];
      rows.set(`${name}:${JSON.stringify(key)}`, value);
    },
  });
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const tx: Record<string, unknown> = { objectStore: store };
      // After the microtasks the get/put chain runs on.
      setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
      return tx;
    },
    close: () => {},
  };
  return {
    rows,
    idb: {
      open() {
        const req: Record<string, unknown> = { result: db };
        setTimeout(() => (req.onsuccess as (() => void) | undefined)?.(), 0);
        return req;
      },
    },
  };
}

describe("archiveRuns — whose archive a run lands in", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    accountScope.switchTo(null);
  });

  it("files the run under the account that was signed in when it was recorded", async () => {
    // useHistory.record fires `void archiveRuns([run])` and does not wait for it, so
    // a sign-out landing inside the IndexedDB open used to re-answer "whose is this?"
    // as ANONYMOUS. The sign-out purge is addressed to the account by NAME, so it
    // could not reach the row — the just-graded take was left in the signed-out pile
    // for the next person on a shared iPad to page into their own history.
    const { rows, idb } = fakeIndexedDb();
    vi.stubGlobal("indexedDB", idb);
    accountScope.switchTo("alice");

    const writing = archiveRuns([run({ id: "just-graded" })]);
    accountScope.switchTo(null); // …she signs out while the database is opening
    await writing;

    expect([...rows.keys()]).toContain('runs:["alice","just-graded"]');
    expect([...rows.keys()]).not.toContain('runs:["","just-graded"]');
  });
});
