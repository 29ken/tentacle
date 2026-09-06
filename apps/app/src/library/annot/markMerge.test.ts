import { describe, expect, it } from "vitest";
import { removeMark, removeMarks, parseDoc, serializeDoc } from "./markDoc.ts";
import { TOMBSTONE_TTL_MS, addTombstones, mergeDocs, parseTombstones } from "./markMerge.ts";
import type { Mark, MarkDoc, StampMark } from "./types.ts";

const stamp = (id: string, at: number): StampMark => ({
  kind: "stamp",
  symbol: "bowDown",
  id,
  at,
  layer: "student",
  anchor: { kind: "note", measure: 1, staff: 0, noteIndex: 0, dx: 0, dy: 0 },
});

const doc = (marks: Mark[], rev = 0, deleted?: { id: string; at: number }[]): MarkDoc => ({
  scoreId: "pdmx:abc",
  marks,
  rev,
  ...(deleted ? { deleted } : {}),
});

const ids = (d: MarkDoc): string[] => d.marks.map((m) => m.id);

describe("mergeDocs — union", () => {
  it("keeps marks only one side has, in both directions", () => {
    const local = doc([stamp("a", 100)]);
    const remote = doc([stamp("b", 200)]);
    expect(ids(mergeDocs(local, remote))).toEqual(["a", "b"]);
    expect(ids(mergeDocs(remote, local))).toEqual(["a", "b"]);
  });

  it("does not duplicate a mark both sides already have", () => {
    const shared = stamp("a", 100);
    expect(ids(mergeDocs(doc([shared]), doc([shared])))).toEqual(["a"]);
  });

  it("returns the SAME reference when the remote adds nothing", () => {
    // The no-op convention the store's `apply` keys off: an in-sync score must not
    // land a history entry or schedule a write just for being opened.
    const local = doc([stamp("a", 100)]);
    expect(mergeDocs(local, doc([stamp("a", 100)]))).toBe(local);
    expect(mergeDocs(local, doc([]))).toBe(local);
  });

  it("clears both revs so the merge is never rejected as stale on push", () => {
    const merged = mergeDocs(doc([stamp("a", 1)], 3), doc([stamp("b", 2)], 9));
    expect(merged.rev).toBeGreaterThan(9);
  });
});

describe("mergeDocs — erase", () => {
  it("does not resurrect a mark the other device still holds", () => {
    // The bug union alone would cause: the iPad erases, the phone still has it, and
    // the next merge hands it straight back.
    const erasedHere = removeMark(doc([stamp("a", 100), stamp("b", 200)]), "a");
    const stillThere = doc([stamp("a", 100), stamp("b", 200)]);
    expect(ids(mergeDocs(erasedHere, stillThere))).toEqual(["b"]);
    expect(ids(mergeDocs(stillThere, erasedHere))).toEqual(["b"]);
  });

  it("carries the tombstone into the result so it survives the next round trip", () => {
    const merged = mergeDocs(removeMark(doc([stamp("a", 1)]), "a"), doc([stamp("a", 1)]));
    expect(merged.deleted?.map((t) => t.id)).toEqual(["a"]);
  });

  it("forgets an erase once it is older than the TTL", () => {
    const old = Date.now() - TOMBSTONE_TTL_MS - 1;
    const local = doc([], 1, [{ id: "a", at: old }]);
    // Past the TTL the tombstone is dropped, so the mark is no longer suppressed —
    // the documented cost of not keeping tombstones forever.
    expect(ids(mergeDocs(local, doc([stamp("a", 100)])))).toEqual(["a"]);
    expect(mergeDocs(local, doc([stamp("a", 100)])).deleted).toBeUndefined();
  });

  it("keeps an erase that is still inside the TTL", () => {
    const recent = Date.now() - TOMBSTONE_TTL_MS + 60_000;
    const local = doc([], 1, [{ id: "a", at: recent }]);
    expect(ids(mergeDocs(local, doc([stamp("a", 100)])))).toEqual([]);
  });
});

describe("mergeDocs — determinism", () => {
  it("orders marks by draw time so tape still covers what it was drawn over", () => {
    const local = doc([stamp("late", 300), stamp("early", 100)]);
    const remote = doc([stamp("mid", 200)]);
    expect(ids(mergeDocs(local, remote))).toEqual(["early", "mid", "late"]);
  });

  it("breaks an exact time tie on id, identically on both devices", () => {
    const a = mergeDocs(doc([stamp("b", 5)]), doc([stamp("a", 5)]));
    const b = mergeDocs(doc([stamp("a", 5)]), doc([stamp("b", 5)]));
    expect(ids(a)).toEqual(["a", "b"]);
    expect(ids(b)).toEqual(["a", "b"]);
  });

  it("agrees on the winner when the same id diverged, whichever side is 'local'", () => {
    // Only reachable via updateMark (dragging a stamp). Both devices must pick the
    // same survivor or they push different documents at each other forever.
    const mine: StampMark = { ...stamp("a", 5), symbol: "bowUp" };
    const theirs: StampMark = { ...stamp("a", 5), symbol: "bowDown" };
    const one = mergeDocs(doc([mine]), doc([theirs])).marks[0];
    const two = mergeDocs(doc([theirs]), doc([mine])).marks[0];
    expect(one).toEqual(two);
  });

  it("prefers the newer edit of a diverged mark", () => {
    const older: StampMark = { ...stamp("a", 5), symbol: "bowUp" };
    const newer: StampMark = { ...stamp("a", 9), symbol: "bowDown" };
    expect(mergeDocs(doc([older]), doc([newer])).marks[0]).toEqual(newer);
    expect(mergeDocs(doc([newer]), doc([older])).marks[0]).toEqual(newer);
  });

  it("prefers the edited copy over the untouched one drawn at the same moment", () => {
    // An in-place edit leaves `at` alone on purpose — it is the paint order — so without
    // `editedAt` this pair falls to the arbitrary tie-break and the edit is thrown away on
    // BOTH devices. The stamp is what makes the edit win instead.
    const untouched: StampMark = { ...stamp("a", 5), symbol: "bowUp" };
    const edited: StampMark = { ...stamp("a", 5), symbol: "bowDown", editedAt: 9 };
    expect(mergeDocs(doc([untouched]), doc([edited])).marks[0]).toEqual(edited);
    expect(mergeDocs(doc([edited]), doc([untouched])).marks[0]).toEqual(edited);
  });

  it("keeps an edited mark where it was drawn, not where it was edited", () => {
    // The reason `editedAt` is a second field: bumping `at` would lift the edited stroke
    // above the tape drawn over it on every device that merged the change.
    const edited: StampMark = { ...stamp("early", 100), editedAt: 900 };
    const merged = mergeDocs(doc([edited]), doc([stamp("late", 300)]));
    expect(ids(merged)).toEqual(["early", "late"]);
  });

  it("converges: both devices reach the same document from the same pair", () => {
    const local = removeMark(doc([stamp("a", 1), stamp("b", 2)]), "b");
    const remote = doc([stamp("b", 2), stamp("c", 3)]);
    const onDeviceA = mergeDocs(local, remote);
    const onDeviceB = mergeDocs(remote, local);
    expect(ids(onDeviceA)).toEqual(ids(onDeviceB));
    expect(onDeviceA.deleted).toEqual(onDeviceB.deleted);
  });
});

describe("mergeDocs — robustness", () => {
  it("keeps the local scoreId even if the remote payload disagrees", () => {
    const merged = mergeDocs(doc([stamp("a", 1)]), { ...doc([stamp("b", 2)]), scoreId: "other" });
    expect(merged.scoreId).toBe("pdmx:abc");
  });

  it("preserves unknown top-level fields from the local document", () => {
    const local = { ...doc([stamp("a", 1)]), futureField: 42 } as MarkDoc;
    const merged = mergeDocs(local, doc([stamp("b", 2)]));
    expect((merged as unknown as { futureField: number }).futureField).toBe(42);
  });

  it("survives malformed marks and tombstones on either side", () => {
    const junk = {
      scoreId: "pdmx:abc",
      marks: [null, { noId: true }, stamp("a", 1)],
      rev: 0,
      deleted: [null, { id: 7 }, { id: "z" }],
    } as unknown as MarkDoc;
    expect(ids(mergeDocs(junk, doc([stamp("b", 2)])))).toEqual(["a", "b"]);
  });
});

describe("erase records a tombstone", () => {
  it("removeMark tombstones the id it removed", () => {
    expect(removeMark(doc([stamp("a", 1)]), "a").deleted?.map((t) => t.id)).toEqual(["a"]);
  });

  it("removeMarks tombstones every id it actually removed", () => {
    const d = removeMarks(doc([stamp("a", 1), stamp("b", 2), stamp("c", 3)]), ["a", "c"]);
    expect(d.deleted?.map((t) => t.id).sort()).toEqual(["a", "c"]);
  });

  it("does not tombstone ids that matched nothing", () => {
    // A tombstone for an id this device never had would suppress that mark when it
    // later arrives from another device.
    const d = removeMarks(doc([stamp("a", 1)]), ["a", "ghost"]);
    expect(d.deleted?.map((t) => t.id)).toEqual(["a"]);
  });

  it("leaves a no-op erase completely alone, same reference", () => {
    const d = doc([stamp("a", 1)]);
    expect(removeMark(d, "nope")).toBe(d);
    expect(removeMarks(d, ["nope"])).toBe(d);
  });

  it("undo restores an erased mark, because history predates the tombstone", () => {
    const before = doc([stamp("a", 1)]);
    const after = removeMark(before, "a");
    expect(ids(after)).toEqual([]);
    // History holds whole documents, so the pre-erase snapshot has no tombstone and
    // merging it forward does not re-apply the delete.
    expect(ids(mergeDocs(before, before))).toEqual(["a"]);
  });
});

describe("tombstones round-trip through storage", () => {
  it("serialize → parse keeps them", () => {
    const d = removeMark(doc([stamp("a", 1)]), "a");
    expect(parseDoc("pdmx:abc", serializeDoc(d)).deleted?.map((t) => t.id)).toEqual(["a"]);
  });

  it("a document with no erases serializes without the field", () => {
    expect(serializeDoc(doc([stamp("a", 1)]))).not.toContain("deleted");
    expect(parseDoc("pdmx:abc", serializeDoc(doc([stamp("a", 1)]))).deleted).toBeUndefined();
  });

  it("parseTombstones drops junk, dedups, and defaults a missing time", () => {
    expect(parseTombstones([{ id: "a", at: 5 }, { id: "a", at: 9 }, { id: "b" }, 3, null])).toEqual(
      [
        { id: "a", at: 5 },
        { id: "b", at: 0 },
      ],
    );
    expect(parseTombstones("nope")).toBeUndefined();
    expect(parseTombstones([])).toBeUndefined();
  });

  it("addTombstones keeps the newest time for a repeated id", () => {
    const first = addTombstones(doc([]), ["a"], 100);
    const second = addTombstones({ ...doc([]), deleted: first }, ["a"], 500);
    expect(second).toEqual([{ id: "a", at: 500 }]);
  });
});
