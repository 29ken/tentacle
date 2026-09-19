/**
 * The owner-keyed hold for a kept scan's take list and page plan — the key arithmetic
 * and the folds, over an in-memory store. What the hold is FOR (no account sees
 * another's takes) is purgeLibrary.kept.test.ts; this file pins the moves themselves.
 */
import { describe, expect, it } from "vitest";
import { planKey } from "./reader/pagePlan.ts";
import { parseRecordings, recordingsKey } from "./recordings.ts";
import {
  dropHeldStateExcept,
  heldPlanKey,
  heldRecordingsKey,
  holdScanState,
  moveHeldState,
  parseHeldKey,
  restoreScanState,
  type HoldStore,
} from "./scanHold.ts";

const memory = (): HoldStore & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return {
    m,
    keys: () => [...m.keys()],
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
};

const take = (id: string, createdAt: number, title = id) => ({
  id,
  title,
  createdAt,
  durationS: 1,
  mime: "audio/mp4",
  page: 1,
  imported: false,
});
const takes = (s: HoldStore, key: string) => parseRecordings(s.getItem(key)).map((r) => r.id);

describe("the keys", () => {
  it("are the bare key with the account's scope suffix", () => {
    expect(heldRecordingsKey("anna", "x")).toBe("tentacle.recordings.x::u:anna");
    expect(heldPlanKey("a b", "x")).toBe("tentacle.pageplan.x::u:a%20b");
  });

  it("parse back to store, scan and owner; a bare key or a stranger's is nothing", () => {
    expect(parseHeldKey(heldRecordingsKey("anna", "x"))).toEqual({ store: "takes", scanId: "x", owner: "anna" });
    expect(parseHeldKey(heldPlanKey("a b", "x"))).toEqual({ store: "plan", scanId: "x", owner: "a b" });
    expect(parseHeldKey(recordingsKey("x"))).toBeNull();
    expect(parseHeldKey(planKey("x"))).toBeNull();
    expect(parseHeldKey("tentacle.recordings.::u:anna")).toBeNull();
    expect(parseHeldKey("tentacle.recordings.x::u:%E0%A4%A")).toBeNull();
    expect(parseHeldKey("tentacle.marks.x::u:anna")).toBeNull();
  });
});

describe("hold and restore", () => {
  it("move the device's list and plan under the owner and back, leaving nothing behind either way", () => {
    const s = memory();
    s.setItem(recordingsKey("x"), JSON.stringify([take("t1", 2), take("t2", 1)]));
    s.setItem(planKey("x"), JSON.stringify({ pages: [{ src: 2 }, { src: 1 }], at: 5 }));
    holdScanState(s, "anna", ["x", "never-had-any"]);
    expect(s.getItem(recordingsKey("x"))).toBeNull();
    expect(s.getItem(planKey("x"))).toBeNull();
    expect(takes(s, heldRecordingsKey("anna", "x"))).toEqual(["t1", "t2"]);
    expect(s.getItem(heldPlanKey("anna", "x"))).toContain('"at":5');
    expect(s.m.size).toBe(2);

    restoreScanState(s, "anna", ["x"]);
    expect(takes(s, recordingsKey("x"))).toEqual(["t1", "t2"]);
    expect(s.getItem(planKey("x"))).toContain('"at":5');
    expect(s.getItem(heldRecordingsKey("anna", "x"))).toBeNull();
    expect(s.getItem(heldPlanKey("anna", "x"))).toBeNull();
  });

  it("fold take lists by id, so a hold meeting an older hold, or a restore meeting takes made meanwhile, keeps both", () => {
    const s = memory();
    s.setItem(heldRecordingsKey("anna", "x"), JSON.stringify([take("old", 1)]));
    s.setItem(recordingsKey("x"), JSON.stringify([take("new", 3), take("old", 1, "renamed")]));
    holdScanState(s, "anna", ["x"]);
    const held = parseRecordings(s.getItem(heldRecordingsKey("anna", "x")));
    expect(held.map((r) => r.id)).toEqual(["new", "old"]);
    expect(held[1].title).toBe("renamed"); // the moving copy is the newer one

    s.setItem(recordingsKey("x"), JSON.stringify([take("meanwhile", 2)]));
    restoreScanState(s, "anna", ["x"]);
    expect(takes(s, recordingsKey("x"))).toEqual(["new", "meanwhile", "old"]);
  });

  it("fold plans by stamp — the later arrangement wins, an unparsable one loses to any that parses", () => {
    const s = memory();
    s.setItem(planKey("x"), JSON.stringify({ pages: [{ src: 1 }], at: 10 }));
    s.setItem(heldPlanKey("anna", "x"), JSON.stringify({ pages: [{ src: 2 }], at: 20 }));
    holdScanState(s, "anna", ["x"]);
    expect(s.getItem(heldPlanKey("anna", "x"))).toContain('"src":2');

    s.setItem(planKey("x"), JSON.stringify({ pages: [{ src: 3 }], at: 30 }));
    restoreScanState(s, "anna", ["x"]);
    expect(s.getItem(planKey("x"))).toContain('"src":3');

    s.setItem(heldPlanKey("anna", "x"), "not json");
    restoreScanState(s, "anna", ["x"]);
    expect(s.getItem(planKey("x"))).toContain('"src":3');
    expect(s.getItem(heldPlanKey("anna", "x"))).toBeNull();
  });

  it("leave the source where it was when the destination cannot be written", () => {
    const s = memory();
    s.setItem(recordingsKey("x"), JSON.stringify([take("t1", 1)]));
    const full: HoldStore = {
      ...s,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    holdScanState(full, "anna", ["x"]);
    // Not moved, not lost: still under the bare key, which the purge then sweeps.
    expect(takes(s, recordingsKey("x"))).toEqual(["t1"]);
    expect(s.getItem(heldRecordingsKey("anna", "x"))).toBeNull();
  });
});

describe("the family sweeps", () => {
  it("dropHeldStateExcept removes the owner's orphans and nothing of anyone else's", () => {
    const s = memory();
    s.setItem(heldRecordingsKey("anna", "kept"), "[]");
    s.setItem(heldPlanKey("anna", "kept"), "{}");
    s.setItem(heldRecordingsKey("anna", "gone"), "[]");
    s.setItem(heldPlanKey("anna", "gone"), "{}");
    s.setItem(heldRecordingsKey("bob", "gone"), "[]");
    s.setItem(recordingsKey("gone"), "[]");
    dropHeldStateExcept(s, "anna", new Set(["kept"]));
    expect([...s.m.keys()].sort()).toEqual(
      [heldRecordingsKey("anna", "kept"), heldPlanKey("anna", "kept"), heldRecordingsKey("bob", "gone"), recordingsKey("gone")].sort(),
    );
  });

  it("moveHeldState re-files everything held under the old name, folding into the new", () => {
    const s = memory();
    s.setItem(heldRecordingsKey("anna", "x"), JSON.stringify([take("a1", 1)]));
    s.setItem(heldPlanKey("anna", "x"), JSON.stringify({ pages: [{ src: 2 }], at: 1 }));
    s.setItem(heldRecordingsKey("annie", "x"), JSON.stringify([take("a2", 2)]));
    s.setItem(heldRecordingsKey("bob", "x"), JSON.stringify([take("b1", 1)]));
    moveHeldState(s, "anna", "annie");
    expect(takes(s, heldRecordingsKey("annie", "x"))).toEqual(["a2", "a1"]);
    expect(s.getItem(heldPlanKey("annie", "x"))).toContain('"src":2');
    expect(s.getItem(heldRecordingsKey("anna", "x"))).toBeNull();
    expect(s.getItem(heldPlanKey("anna", "x"))).toBeNull();
    expect(takes(s, heldRecordingsKey("bob", "x"))).toEqual(["b1"]);
  });
});
