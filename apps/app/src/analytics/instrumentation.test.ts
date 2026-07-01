/**
 * Regression locks for the analytics instrumentation choke points. The track()
 * module is mocked so we assert on the call, not on real queuing. Covers the
 * highest-traffic event (score_recorded) and its known non-fire path (account-
 * sync hydrate), which is the easiest place for a future refactor to regress.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("./track.ts", () => ({
  track: vi.fn(),
  flushAnalytics: vi.fn(),
  __resetAnalyticsForTest: vi.fn(),
}));

import { track } from "./track.ts";
import { useHistory } from "../state/useHistory.ts";
import { runId, type PracticeRun } from "../state/history.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? "2026-06-12T10:00:00.000Z";
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 80;
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
    ...over,
  };
}

describe("analytics instrumentation: score_recorded", () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
    useHistory.getState().clear();
  });

  it("fires exactly once per recorded run, with coarse rounded props", () => {
    useHistory.getState().record(run({ kind: "upload", overall: 87.4 }));
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("score_recorded", { kind: "upload", score: 87 });
  });

  it("does NOT fire on hydrate (account-sync replaying historical runs)", () => {
    useHistory.getState().hydrate([run(), run({ key: "builtin:other", overall: 50 })], {});
    expect(track).not.toHaveBeenCalled();
  });

  it("does NOT fire on remove", () => {
    const r = run();
    useHistory.getState().record(r);
    vi.mocked(track).mockClear();
    useHistory.getState().remove(r.id);
    expect(track).not.toHaveBeenCalled();
  });
});
