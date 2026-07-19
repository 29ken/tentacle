import { describe, expect, it } from "vitest";

import type { PracticeRun } from "./history.ts";
import { preferRicher } from "./runArchive.ts";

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

  it("survives a strip/re-merge cycle without losing detail", () => {
    // What actually happens: run is archived with detail, the display cache
    // ages it past MAX_DETAILED and drops `detail`, then a sync merge re-feeds
    // the stripped copy back to the archive.
    let archived = run({ detail: DETAIL });
    for (let i = 0; i < 5; i++) {
      const { detail: _dropped, ...stripped } = archived;
      archived = preferRicher(archived, stripped as PracticeRun);
    }
    expect(archived.detail).toBe(DETAIL);
  });
});
