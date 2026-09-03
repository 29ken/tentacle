import { describe, expect, it } from "vitest";
import { CHAIN_MIN_MS, chainGrid, chainState } from "./studioChain.ts";

const MIN = 60_000;
// A Thursday.
const NOW = new Date(2026, 8, 3, 15, 0, 0);

/** Practice ms on the day `back` days before NOW. */
function daysBack(pairs: [number, number][]): Record<string, number> {
  const out: Record<string, number> = {};
  const p = (n: number) => String(n).padStart(2, "0");
  for (const [back, ms] of pairs) {
    const d = new Date(2026, 8, 3 - back);
    out[`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`] = ms;
  }
  return out;
}

describe("chainGrid", () => {
  it("lays out whole Monday-started weeks, oldest first", () => {
    const cols = chainGrid({}, NOW, 4);
    expect(cols).toHaveLength(4);
    expect(cols.every((c) => c.length === 7)).toBe(true);
    // The last column holds today (Thursday = index 3).
    expect(cols[3][3].isToday).toBe(true);
    expect(cols[3][3].day).toBe("2026-09-03");
  });

  it("marks the rest of this week as held places, not misses", () => {
    const cols = chainGrid({}, NOW, 2);
    const week = cols[1];
    expect(week.slice(0, 4).every((c) => !c.isFuture)).toBe(true);
    expect(week.slice(4).every((c) => c.isFuture && c.level === 0)).toBe(true);
  });

  it("deepens with the time spent, and ignores a stray few seconds", () => {
    const daily = daysBack([
      [0, 90 * MIN],
      [1, 40 * MIN],
      [2, 20 * MIN],
      [3, 5 * MIN],
      [4, 10_000], // walked in and walked out
    ]);
    const flat = chainGrid(daily, NOW, 3).flat();
    const level = (back: number) => {
      const d = new Date(2026, 8, 3 - back);
      const p = (n: number) => String(n).padStart(2, "0");
      const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      return flat.find((c) => c.day === key)!.level;
    };
    expect(level(0)).toBe(4);
    expect(level(1)).toBe(3);
    expect(level(2)).toBe(2);
    expect(level(3)).toBe(1);
    expect(level(4)).toBe(0);
    expect(CHAIN_MIN_MS).toBe(MIN);
  });
});

describe("chainState", () => {
  it("counts an unbroken run ending today", () => {
    const s = chainState(daysBack([[0, 20 * MIN], [1, 20 * MIN], [2, 20 * MIN]]), NOW);
    expect(s).toMatchObject({ length: 3, litToday: true, atRisk: false });
  });

  it("keeps a chain that reached yesterday alive, and flags it at risk", () => {
    const s = chainState(daysBack([[1, 20 * MIN], [2, 20 * MIN]]), NOW);
    expect(s.length).toBe(2);
    expect(s.litToday).toBe(false);
    expect(s.atRisk).toBe(true);
  });

  it("is not 'at risk' when there's no chain to lose", () => {
    expect(chainState({}, NOW)).toMatchObject({ length: 0, atRisk: false, best: 0 });
  });

  it("ends a chain once a whole day was missed", () => {
    // Today dark, yesterday dark, the day before lit.
    const s = chainState(daysBack([[2, 20 * MIN], [3, 20 * MIN]]), NOW);
    expect(s.length).toBe(0);
    expect(s.atRisk).toBe(false);
    expect(s.best).toBe(2); // but the run itself is still on the record
  });

  it("remembers the best run even after it's broken", () => {
    const s = chainState(
      daysBack([[10, 20 * MIN], [11, 20 * MIN], [12, 20 * MIN], [13, 20 * MIN], [0, 20 * MIN]]),
      NOW,
    );
    expect(s.length).toBe(1);
    expect(s.best).toBe(4);
  });
});
