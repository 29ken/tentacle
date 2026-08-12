/**
 * The Deep's progress travelling with the account.
 *
 * The bug these pin down: the ledger and the hoard were localStorage-only, so
 * signing the same account into a second device met an empty ledger, re-ran
 * adoption, and replayed once-ever beats — Inky hatched again. Every merge here
 * must be a union that only ever ADDS, in either direction.
 */
import { describe, expect, it } from "vitest";
import {
  emptyDeepBackup,
  mergeDeepBackups,
  normalizeDeepBackup,
  type DeepBackup,
} from "./deepBackup.ts";

interface BackupOver {
  ledger?: Partial<DeepBackup["ledger"]>;
  awards?: Partial<DeepBackup["awards"]>;
  unlocked?: string[];
}

function backup(over: BackupOver = {}): DeepBackup {
  const e = emptyDeepBackup();
  return {
    ledger: { ...e.ledger, ...over.ledger },
    awards: { ...e.awards, ...over.awards },
    unlocked: over.unlocked ?? e.unlocked,
  };
}

describe("normalizeDeepBackup", () => {
  it("reads a v1 blob (no deep at all) as an empty backup", () => {
    expect(normalizeDeepBackup(undefined)).toEqual(emptyDeepBackup());
    expect(normalizeDeepBackup(null)).toEqual(emptyDeepBackup());
    expect(normalizeDeepBackup("nope")).toEqual(emptyDeepBackup());
  });

  it("keeps the shape and drops garbage rather than trusting it", () => {
    const d = normalizeDeepBackup({
      ledger: { adopted: "2026-01-01", collected: ["h1", 7, "s3"], hatchSeen: "yes" },
      awards: { first90: "2026-02-02", pieces: { "x": { title: "X", days: ["a", "b", "c"] } }, weekCount: 3 },
    });
    expect(d.ledger.adopted).toBe("2026-01-01");
    expect(d.ledger.collected).toEqual(["h1", "s3"]); // the number is dropped
    expect(d.ledger.hatchSeen).toBe(false); // only a real `true` counts
    expect(d.awards.pieces.x.days).toEqual(["a", "b"]); // two days IS recital-ready
    expect(d.awards.weekCount).toBe(3);
  });
});

describe("mergeDeepBackups", () => {
  it("keeps a vignette spent once EITHER device has played it", () => {
    const played = backup({ ledger: { adopted: "2026-01-01", collected: [], hatchSeen: true, encounterSeen: true } });
    const fresh = emptyDeepBackup();
    for (const m of [mergeDeepBackups(fresh, played), mergeDeepBackups(played, fresh)]) {
      expect(m.ledger.hatchSeen).toBe(true);
      expect(m.ledger.encounterSeen).toBe(true);
    }
  });

  it("unions collected honors, so a retrieved rung never queues again", () => {
    const a = backup({ ledger: { adopted: "2026-02-01", collected: ["h1", "h5"], hatchSeen: true, encounterSeen: false } });
    const b = backup({ ledger: { adopted: "2026-01-01", collected: ["h5", "s3"], hatchSeen: false, encounterSeen: true } });
    const m = mergeDeepBackups(a, b);
    expect([...m.ledger.collected].sort()).toEqual(["h1", "h5", "s3"]);
    expect(m.ledger.adopted).toBe("2026-01-01"); // adoption happened once — the first time
  });

  it("is symmetric and idempotent (a stale device can't undo anything)", () => {
    const a = backup({ ledger: { adopted: "2026-02-01", collected: ["h1"], hatchSeen: true, encounterSeen: false } });
    const b = backup({ awards: { initialized: "2026-01-05", first90: "2026-01-06", collected: ["first90"] } });
    expect(mergeDeepBackups(a, b)).toEqual(mergeDeepBackups(b, a));
    expect(mergeDeepBackups(mergeDeepBackups(a, b), a)).toEqual(mergeDeepBackups(a, b));
  });

  it("pools a piece's clean days — two distinct days IS recital-ready", () => {
    const a = backup({ awards: { pieces: { minuet: { title: "Minuet", days: ["2026-01-01"], ready: null } } } });
    const b = backup({ awards: { pieces: { minuet: { title: "Minuet", days: ["2026-01-04"], ready: null } } } });
    const m = mergeDeepBackups(a, b);
    expect(m.awards.pieces.minuet.days).toEqual(["2026-01-01", "2026-01-04"]);
    expect(m.awards.pieces.minuet.ready).toBe("2026-01-04"); // earned across the two devices
  });

  it("keeps the earliest date an honor was earned, and the furthest week count", () => {
    const a = backup({ awards: { first90: "2026-03-01", scales: { "scale:G": "2026-03-02" }, weekCount: 2, lastWeek: "2026-02-23" } });
    const b = backup({ awards: { first90: "2026-01-09", scales: { "scale:G": "2026-05-05", "scale:D": "2026-04-01" }, weekCount: 5, lastWeek: "2026-04-06" } });
    const m = mergeDeepBackups(a, b);
    expect(m.awards.first90).toBe("2026-01-09");
    expect(m.awards.scales["scale:G"]).toBe("2026-03-02");
    expect(m.awards.scales["scale:D"]).toBe("2026-04-01");
    expect(m.awards.weekCount).toBe(5);
    expect(m.awards.lastWeek).toBe("2026-04-06");
  });

  it("merging an empty backup in changes nothing (an account that never synced it)", () => {
    const mine = backup({
      ledger: { adopted: "2026-01-01", collected: ["h1", "h5"], hatchSeen: true, encounterSeen: true },
      awards: { initialized: "2026-01-01", first90: "2026-01-02", weekCount: 3, collected: ["first90"] },
    });
    expect(mergeDeepBackups(mine, emptyDeepBackup())).toEqual(mine);
  });
});
