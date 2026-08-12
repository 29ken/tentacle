/**
 * The display-cache half of session notes. localStorage and IndexedDB are both
 * absent under vitest, so the store degrades to in-memory and the archive write
 * is a no-op — which is exactly the surface worth testing here: that annotating
 * updates the run in place, leaves everything else about it alone, and doesn't
 * throw when the run only exists in the archive.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { runId, type PracticeRun } from "./history.ts";
import { useHistory } from "./useHistory.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? "2026-07-19T10:00:00.000Z";
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 84;
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 12, yellow: 3, red: 0, missing: 0 },
    ...over,
  };
}

describe("useHistory.annotate", () => {
  beforeEach(() => {
    useHistory.setState({ runs: [], sheets: {} });
  });

  it("attaches a note to the matching run only", () => {
    const a = run({ overall: 84 });
    const b = run({ overall: 90 });
    useHistory.setState({ runs: [a, b] });
    useHistory.getState().annotate(a, "third finger flat on the shift");
    const [first, second] = useHistory.getState().runs;
    expect(first.note).toBe("third finger flat on the shift");
    expect(second.note).toBeUndefined();
  });

  it("keeps the run's detail and score when the note changes", () => {
    const detail = { notes: [] } as unknown as PracticeRun["detail"];
    const r = run({ detail });
    useHistory.setState({ runs: [r] });
    useHistory.getState().annotate(r, "slow it down next time");
    const stored = useHistory.getState().runs[0];
    expect(stored.detail).toBe(detail);
    expect(stored.overall).toBe(84);
  });

  it("clearing a note removes the field entirely", () => {
    const r = run({ note: "old thought" });
    useHistory.setState({ runs: [r] });
    useHistory.getState().annotate(r, undefined);
    expect("note" in useHistory.getState().runs[0]).toBe(false);
  });

  it("leaves the cache untouched for a run that only lives in the archive", () => {
    const cached = run({ overall: 84 });
    useHistory.setState({ runs: [cached] });
    // Paged in from IndexedDB, older than the display cap — the archive write is
    // the whole update; the cache must not gain a row for it.
    useHistory.getState().annotate(run({ overall: 12, date: "2020-01-01T00:00:00.000Z" }), "hi");
    expect(useHistory.getState().runs).toEqual([cached]);
  });
});

describe("useHistory.refine", () => {
  beforeEach(() => {
    useHistory.setState({ runs: [], sheets: {} });
  });

  it("supersedes the recorded score with the deep report's, on that run only", () => {
    const a = run({ overall: 84 });
    const b = run({ overall: 90 });
    useHistory.setState({ runs: [a, b] });
    useHistory.getState().refine(a.id, { overall: 76, pitch: 78, rhythm: 71 });
    const [first, second] = useHistory.getState().runs;
    expect(first.overall).toBe(76);
    expect(first.quickOverall).toBe(84);
    expect(second.overall).toBe(90);
    expect(second.quickOverall).toBeUndefined();
  });

  it("keeps everything else about the run — detail, note, grades", () => {
    const detail = { notes: [] } as unknown as PracticeRun["detail"];
    const r = run({ detail, note: "shifts felt better" });
    useHistory.setState({ runs: [r] });
    useHistory.getState().refine(r.id, { overall: 76 });
    const stored = useHistory.getState().runs[0];
    expect(stored.detail).toBe(detail);
    expect(stored.note).toBe("shifts felt better");
    expect(stored.grades).toEqual(r.grades);
  });

  it("is a no-op on the cache for an unknown id (the archive write is the update)", () => {
    const cached = run({ overall: 84 });
    useHistory.setState({ runs: [cached] });
    useHistory.getState().refine("no-such-run", { overall: 10 });
    expect(useHistory.getState().runs).toEqual([cached]);
  });
});
