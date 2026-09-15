/**
 * These tests exist because this module is where a student's work gets lost.
 *
 * The bias throughout is toward the failure modes that are SILENT: a mutation that
 * aliases its input (so undo restores a state that was mutated underneath it), an
 * unknown mark kind quietly dropped by a load/save round-trip, a debounce that swallows
 * the final write. Each of those ships green under a test that only checks the happy
 * path, and each of them costs a lesson's worth of markings.
 */
import { describe, it, expect, vi } from "vitest";
import { emptyDoc, type InkMark, type Mark, type MarkDoc, type StampMark } from "./types.ts";
import {
  HISTORY_LIMIT,
  SAVE_DEBOUNCE_MS,
  absorb,
  addMark,
  amend,
  canRedo,
  canUndo,
  commit,
  createSaver,
  emptyHistory,
  findMark,
  loadDoc,
  markKey,
  marksAt,
  marksInMeasure,
  marksOnPage,
  moveMarkKeys,
  parseDoc,
  parseDocWithLoss,
  purgeMarkKeys,
  redo,
  removeMark,
  removeMarks,
  saveDoc,
  serializeDoc,
  spliceMarks,
  undo,
  updateMark,
  type KeyStore,
  type MarkStorage,
} from "./markDoc.ts";
import { markKeyFor } from "./markScope.ts";

const stamp = (id: string, measure = 1, noteIndex = 0): StampMark => ({
  id,
  kind: "stamp",
  symbol: "bowDown",
  layer: "student",
  at: 1000,
  anchor: { kind: "note", measure, staff: 1, noteIndex, dx: 0, dy: -1.5 },
});

const ink = (id: string, page = 0): InkMark => ({
  id,
  kind: "ink",
  tool: "pen",
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.3, y: 0.4 },
  ],
  color: "#c00",
  width: 0.004,
  layer: "teacher",
  at: 2000,
  anchor: { kind: "pixel", page, x: 0.5, y: 0.5 },
});

/** In-memory storage, so the persistence tests run in node with no DOM and no device. */
function fakeStorage(seed: Record<string, string> = {}): MarkStorage & {
  data: Record<string, string>;
  writes: number;
} {
  const data = { ...seed };
  const s = {
    data,
    writes: 0,
    read: async (id: string) => (id in data ? data[id] : null),
    write: async (id: string, raw: string) => {
      s.writes++;
      data[id] = raw;
    },
    remove: async (id: string) => {
      delete data[id];
    },
  };
  return s;
}

// --- mutation ---------------------------------------------------------------

describe("mutation", () => {
  it("addMark bumps rev and leaves the input untouched", () => {
    const a = emptyDoc("s1");
    const b = addMark(a, stamp("m1"));
    expect(b.rev).toBe(1);
    expect(b.marks).toHaveLength(1);
    // The input must be pristine: history holds it, so mutating it corrupts undo.
    expect(a.rev).toBe(0);
    expect(a.marks).toHaveLength(0);
    expect(b).not.toBe(a);
    expect(b.marks).not.toBe(a.marks);
  });

  it("keeps marks in paint order, newest last", () => {
    const doc = [stamp("m1"), stamp("m2"), stamp("m3")].reduce(addMark, emptyDoc("s1"));
    expect(doc.marks.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(doc.rev).toBe(3);
  });

  it("removeMark bumps rev and does not mutate the input", () => {
    const a = [stamp("m1"), stamp("m2")].reduce(addMark, emptyDoc("s1"));
    const b = removeMark(a, "m1");
    expect(b.marks.map((m) => m.id)).toEqual(["m2"]);
    expect(b.rev).toBe(a.rev + 1);
    expect(a.marks).toHaveLength(2);
  });

  it("updateMark patches one mark, shares the others, and bumps rev", () => {
    const a = [stamp("m1"), stamp("m2")].reduce(addMark, emptyDoc("s1"));
    const b = updateMark(a, "m2", { layer: "teacher" });
    expect(findMark(b, "m2")?.layer).toBe("teacher");
    expect(findMark(a, "m2")?.layer).toBe("student"); // input untouched
    expect(b.rev).toBe(a.rev + 1);
    // Untouched marks are shared by reference — this is what makes history snapshots cheap.
    expect(b.marks[0]).toBe(a.marks[0]);
  });

  it("updateMark refuses to change id or kind", () => {
    const a = addMark(emptyDoc("s1"), stamp("m1"));
    const b = updateMark(a, "m1", { id: "hijacked", kind: "text" } as unknown as Partial<Mark>);
    const m = b.marks[0] as StampMark;
    expect(m.id).toBe("m1"); // a renamed mark would be unerasable
    expect(m.kind).toBe("stamp"); // a kind swap makes the renderer read absent fields
    expect(m.symbol).toBe("bowDown");
  });

  it("removeMarks drops a whole eraser drag in one revision", () => {
    const a = [stamp("m1"), stamp("m2"), stamp("m3")].reduce(addMark, emptyDoc("s1"));
    const b = removeMarks(a, ["m1", "m3", "never-existed"]);
    expect(b.marks.map((m) => m.id)).toEqual(["m2"]);
    expect(b.rev).toBe(a.rev + 1); // one revision, not three
  });
});

// --- splice: what a precision erase commits ----------------------------------

/**
 * `spliceMarks` is where a precision erase meets the document, and it has exactly two jobs
 * beyond "swap these marks": keep PAINT ORDER (tape covers what was drawn before it, so a
 * cut stroke appended at the end would jump above the tape over it) and leave a TOMBSTONE,
 * without which the union in `markMerge.ts` hands the erased original back from the other
 * device days later. Both failures are silent, so both are pinned here.
 */
describe("spliceMarks", () => {
  const three = (): MarkDoc => [stamp("m1"), stamp("m2"), stamp("m3")].reduce(addMark, emptyDoc("s1"));

  it("replaces a mark IN PLACE, so the pieces keep the original's paint order", () => {
    const a = three();
    const b = spliceMarks(a, [{ id: "m2", with: [stamp("p1"), stamp("p2")] }]);
    expect(b.marks.map((m) => m.id)).toEqual(["m1", "p1", "p2", "m3"]);
    expect(b.rev).toBe(a.rev + 1);
    expect(a.marks.map((m) => m.id)).toEqual(["m1", "m2", "m3"]); // input untouched
  });

  it("removes a mark when nothing is left of it", () => {
    const b = spliceMarks(three(), [{ id: "m2", with: [] }]);
    expect(b.marks.map((m) => m.id)).toEqual(["m1", "m3"]);
  });

  it("applies several cuts in ONE revision — a drag can trim two overlapping strokes", () => {
    const a = three();
    const b = spliceMarks(a, [
      { id: "m1", with: [stamp("p1")] },
      { id: "m3", with: [] },
    ]);
    expect(b.marks.map((m) => m.id)).toEqual(["p1", "m2"]);
    expect(b.rev).toBe(a.rev + 1);
  });

  it("tombstones the id it replaced, or the other device hands the uncut stroke back", () => {
    const b = spliceMarks(three(), [{ id: "m2", with: [stamp("p1"), stamp("p2")] }]);
    expect(b.deleted?.map((t) => t.id)).toEqual(["m2"]);
  });

  it("skips the tombstone for an id that never left this device", () => {
    // The intermediate pieces one drag makes and immediately re-cuts. Tombstoning them
    // would leave a dead sync entry per pointermove for an id nobody else has ever seen.
    const a = spliceMarks(three(), [{ id: "m2", with: [stamp("p1")] }]);
    const b = spliceMarks(a, [{ id: "p1", with: [stamp("p2")], unshared: true }]);
    expect(b.marks.map((m) => m.id)).toEqual(["m1", "p2", "m3"]);
    expect(b.deleted?.map((t) => t.id)).toEqual(["m2"]); // m2's stands; p1's is not added
  });

  it("ignores an id that is no longer in the document", () => {
    // Reachable in normal use: the placement a pointermove tests against can be one render
    // behind the document it is editing.
    const a = three();
    expect(spliceMarks(a, [{ id: "gone", with: [stamp("p1")] }])).toBe(a);
    expect(spliceMarks(a, [])).toBe(a);
  });

  it("returns the SAME doc when the successors are the marks they replace", () => {
    const a = three();
    expect(spliceMarks(a, [{ id: "m2", with: [a.marks[1]] }])).toBe(a);
  });
});

describe("unknown ids are no-ops, never throws", () => {
  const doc = [stamp("m1")].reduce(addMark, emptyDoc("s1"));

  it("removeMark returns the identical doc", () => {
    const out = removeMark(doc, "gone");
    expect(out).toBe(doc); // same reference: rev must NOT advance for a no-op
  });

  it("updateMark returns the identical doc", () => {
    expect(updateMark(doc, "gone", { layer: "teacher" })).toBe(doc);
  });

  it("removeMarks with no matches returns the identical doc", () => {
    expect(removeMarks(doc, ["gone", "also-gone"])).toBe(doc);
  });

  it("a no-op on an empty doc is still fine", () => {
    const e = emptyDoc("s1");
    expect(removeMark(e, "anything")).toBe(e);
  });
});

// --- queries ----------------------------------------------------------------

describe("queries", () => {
  const doc = [stamp("a", 3, 0), stamp("b", 3, 1), stamp("c", 4, 0), ink("d", 2)].reduce(
    addMark,
    emptyDoc("s1"),
  );

  it("marksAt filters in paint order", () => {
    expect(marksAt(doc, (m) => m.layer === "student").map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("findMark returns undefined rather than throwing on a stale id", () => {
    expect(findMark(doc, "a")?.id).toBe("a");
    expect(findMark(doc, "gone")).toBeUndefined();
  });

  it("marksInMeasure ignores pixel-anchored marks and can narrow by staff", () => {
    expect(marksInMeasure(doc, 3).map((m) => m.id)).toEqual(["a", "b"]);
    expect(marksInMeasure(doc, 3, 2)).toEqual([]);
    expect(marksInMeasure(doc, 2)).toEqual([]); // the ink on page 2 is not measure 2
  });

  it("marksOnPage returns only pixel anchors for that page", () => {
    expect(marksOnPage(doc, 2).map((m) => m.id)).toEqual(["d"]);
    expect(marksOnPage(doc, 0)).toEqual([]);
  });
});

// --- history ----------------------------------------------------------------

const ids = (d: MarkDoc): string[] => d.marks.map((m) => m.id);

describe("undo / redo", () => {
  it("walks a realistic edit sequence backwards and forwards", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    h = commit(h, addMark(h.present, stamp("m2")));
    h = commit(h, updateMark(h.present, "m1", { layer: "teacher" }));
    h = commit(h, removeMark(h.present, "m2"));
    expect(ids(h.present)).toEqual(["m1"]);

    h = undo(h); // un-erase m2
    expect(ids(h.present)).toEqual(["m1", "m2"]);
    h = undo(h); // un-patch m1
    expect(findMark(h.present, "m1")?.layer).toBe("student");
    expect(canUndo(h)).toBe(true);
    expect(canRedo(h)).toBe(true);

    h = redo(h);
    expect(findMark(h.present, "m1")?.layer).toBe("teacher");
    h = redo(h);
    expect(ids(h.present)).toEqual(["m1"]);
    expect(canRedo(h)).toBe(false);
  });

  it("undoing to the very start empties the document", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    h = commit(h, addMark(h.present, stamp("m2")));
    h = undo(undo(h));
    expect(h.present.marks).toEqual([]);
    expect(canUndo(h)).toBe(false);
  });

  it("undo and redo at the ends of the stack are no-ops that return the same history", () => {
    const h = emptyHistory(emptyDoc("s1"));
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
  });

  it("absorb folds the account's document into every snapshot without adding a step", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    h = commit(h, addMark(h.present, stamp("m2")));
    h = undo(h); // one step behind, one ahead
    const fold = (d: MarkDoc) => addMark(d, stamp("theirs"));
    const folded = absorb(h, fold);
    expect(folded.past).toHaveLength(1);
    expect(folded.future).toHaveLength(1);
    expect(ids(folded.present)).toEqual(["m1", "theirs"]);
    expect(ids(undo(folded).present)).toEqual(["theirs"]);
    expect(ids(redo(folded).present)).toEqual(["m1", "m2", "theirs"]);
  });

  it("absorb of a no-op returns the same history", () => {
    const h = commit(emptyHistory(emptyDoc("s1")), addMark(emptyDoc("s1"), stamp("m1")));
    expect(absorb(h, (d) => d)).toBe(h);
  });

  it("a new commit clears redo", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    h = commit(h, addMark(h.present, stamp("m2")));
    h = undo(h);
    expect(canRedo(h)).toBe(true);

    h = commit(h, addMark(h.present, stamp("m3"))); // edit from the rewound state
    expect(canRedo(h)).toBe(false);
    expect(h.future).toEqual([]);
    expect(ids(h.present)).toEqual(["m1", "m3"]); // m2 is unreachable, as intended
  });

  it("amend folds the rest of one gesture into the step already on the stack", () => {
    // An eraser drag edits the document on nearly every pointermove. Committed one per
    // sample they are dozens of undo steps for one sweep of the hand, AND they push the
    // real history off the end of HISTORY_LIMIT.
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1"))); // something to undo back to
    h = commit(h, addMark(h.present, stamp("e1"))); // the gesture's first sample
    const depth = h.past.length;
    for (const id of ["e2", "e3", "e4"]) h = amend(h, addMark(h.present, stamp(id)));

    expect(ids(h.present)).toEqual(["m1", "e1", "e2", "e3", "e4"]);
    expect(h.past.length).toBe(depth); // the drag added no further steps
    h = undo(h);
    expect(ids(h.present)).toEqual(["m1"]); // ONE undo takes the whole gesture back
  });

  it("amend clears redo like any other edit, and no-ops on an unchanged doc", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    h = commit(h, addMark(h.present, stamp("m2")));
    h = undo(h);
    expect(canRedo(h)).toBe(true);
    h = amend(h, addMark(h.present, stamp("m3")));
    expect(canRedo(h)).toBe(false);
    expect(amend(h, h.present)).toBe(h);
  });

  it("a no-op mutation does not enter history", () => {
    let h = emptyHistory(emptyDoc("s1"));
    h = commit(h, addMark(h.present, stamp("m1")));
    const before = h;
    h = commit(h, removeMark(h.present, "stale-id"));
    expect(h).toBe(before); // otherwise stale-id erases push real history off the bound
  });

  it("rev only ever moves forward, including through undo", () => {
    // A sync layer orders writes by rev, so 4 -> 3 -> 4-with-different-content would let
    // two devices disagree about which state a rev names.
    let h = emptyHistory(emptyDoc("s1"));
    const seen: number[] = [];
    h = commit(h, addMark(h.present, stamp("m1")));
    seen.push(h.present.rev);
    h = commit(h, addMark(h.present, stamp("m2")));
    seen.push(h.present.rev);
    h = undo(h);
    seen.push(h.present.rev);
    h = redo(h);
    seen.push(h.present.rev);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
  });

  it("bounds the undo stack at HISTORY_LIMIT and keeps the MOST RECENT states", () => {
    let h = emptyHistory(emptyDoc("s1"));
    const total = HISTORY_LIMIT + 20;
    for (let i = 0; i < total; i++) h = commit(h, addMark(h.present, stamp(`m${i}`)));
    expect(h.past).toHaveLength(HISTORY_LIMIT);

    // Undoing the full depth walks back exactly HISTORY_LIMIT edits, no further.
    for (let i = 0; i < HISTORY_LIMIT; i++) h = undo(h);
    expect(canUndo(h)).toBe(false);
    expect(h.present.marks).toHaveLength(total - HISTORY_LIMIT);
  });

  it("bounds the redo stack too", () => {
    let h = emptyHistory(emptyDoc("s1"));
    for (let i = 0; i < HISTORY_LIMIT + 10; i++) h = commit(h, addMark(h.present, stamp(`m${i}`)));
    for (let i = 0; i < HISTORY_LIMIT; i++) h = undo(h);
    expect(h.future.length).toBeLessThanOrEqual(HISTORY_LIMIT);
  });
});

// --- serialization / forward compatibility ----------------------------------

describe("serialization", () => {
  it("round-trips a document exactly", () => {
    const doc = [stamp("m1"), ink("m2")].reduce(addMark, emptyDoc("s1"));
    expect(parseDoc("s1", serializeDoc(doc))).toEqual(doc);
  });

  it("takes scoreId from the key, not the payload", () => {
    // The key is where the document was found, so it is the truth; a payload that
    // disagrees (a hand-copied file) must not orphan the marks under a phantom id.
    const raw = JSON.stringify({ scoreId: "wrong", marks: [stamp("m1")], rev: 1 });
    expect(parseDoc("s1", raw).scoreId).toBe("s1");
  });
});

describe("forward compatibility: a newer build's marks survive an older build", () => {
  /** What a future version might write: a mark kind, an anchor kind, extra fields on a
   *  known mark, and a top-level document field, none of which exist in this build. */
  const future = {
    scoreId: "s1",
    rev: 7,
    syncedAt: 123456, // unknown top-level field
    marks: [
      stamp("known"),
      { id: "f1", kind: "sticker", emoji: "🎻", layer: "teacher", at: 5, anchor: { kind: "note", measure: 2, staff: 1, noteIndex: 0, dx: 0, dy: 0 } },
      { id: "f2", kind: "stamp", symbol: "harmonic3", layer: "teacher", at: 6, anchor: { kind: "system", system: 4, t: 0.25 } },
      { ...stamp("f3"), rotation: 45, opacity: 0.5 }, // unknown fields on a known kind
    ],
  };

  it("preserves unknown mark kinds, anchor kinds and fields through load -> save", () => {
    const raw = JSON.stringify(future);
    const loaded = parseDoc("s1", raw);
    expect(loaded.marks).toHaveLength(4);
    // Byte-identical re-serialization of everything we did not touch.
    expect(JSON.parse(serializeDoc(loaded))).toEqual(future);
  });

  it("keeps unknown marks intact across an edit made by the older build", () => {
    const loaded = parseDoc("s1", JSON.stringify(future));
    const edited = addMark(removeMark(loaded, "known"), stamp("mine"));
    const back = parseDoc("s1", serializeDoc(edited));
    expect(back.marks.map((m) => m.id)).toEqual(["f1", "f2", "f3", "mine"]);
    expect(back.marks[0]).toEqual(future.marks[1]);
    expect(back.marks[1]).toEqual(future.marks[2]);
    // Unknown top-level fields are not on the MarkDoc type by construction — that is the
    // point — so reading one back needs the cast.
    expect((back as unknown as Record<string, unknown>).syncedAt).toBe(123456);
  });

  it("an unknown mark is still addressable by id", () => {
    // Erase must work on marks this build cannot render, or they become unremovable.
    const loaded = parseDoc("s1", JSON.stringify(future));
    expect(findMark(loaded, "f1")).toBeDefined();
    expect(removeMark(loaded, "f1").marks.map((m) => m.id)).toEqual(["known", "f2", "f3"]);
  });
});

describe("corrupt or absent storage yields an empty doc, never a throw", () => {
  const cases: Array<[string, string | null | undefined]> = [
    ["absent", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["truncated json", '{"scoreId":"s1","marks":[{"id":"m1"'],
    ["not json at all", "<html>404</html>"],
    ["json but a primitive", "42"],
    ["json but an array", "[1,2,3]"],
    ["json null", "null"],
    ["object with no marks array", '{"scoreId":"s1","rev":3}'],
    ["marks is not an array", '{"marks":{"m1":{}},"rev":1}'],
  ];
  for (const [name, raw] of cases) {
    it(name, () => {
      const doc = parseDoc("s1", raw);
      expect(doc).toEqual(emptyDoc("s1"));
    });
  }

  // REGRESSION: entries without a string id used to be DROPPED, and because the next save
  // wrote the truncated document straight back, one malformed field deleted a student's marks
  // permanently and silently. A drawn mark with a broken id is still a drawn mark: it gets an
  // id so it is addressable, and only entries that are not objects at all are discarded.
  it("repairs an unusable id instead of deleting the mark", () => {
    const raw = JSON.stringify({
      marks: [stamp("ok"), null, 5, "nope", { kind: "stamp" }, { id: 7 }, stamp("ok2")],
      rev: 2,
    });
    const out = parseDocWithLoss("s1", raw);
    // Both real marks survive, and so do the two object entries with broken ids.
    expect(out.doc.marks.length).toBe(4);
    expect(out.doc.marks.map((m) => m.id)).toEqual(["ok", "recovered-4", "recovered-5", "ok2"]);
    expect(out.repairedIds).toBe(2);
    expect(out.droppedEntries).toBe(3); // null, 5, "nope" — not marks under any reading
    // Every id is unique, or erasing one mark would erase another.
    expect(new Set(out.doc.marks.map((m) => m.id)).size).toBe(4);
  });

  it("de-duplicates ids so erase can never take two marks at once", () => {
    const raw = JSON.stringify({ marks: [stamp("dup"), stamp("dup")], rev: 1 });
    const doc = parseDoc("s1", raw);
    expect(doc.marks.length).toBe(2);
    expect(new Set(doc.marks.map((m) => m.id)).size).toBe(2);
  });

  it("survives a round trip without losing the repaired marks", () => {
    const raw = JSON.stringify({ marks: [{ id: 7, kind: "stamp" }], rev: 1 });
    const once = parseDoc("s1", raw);
    const twice = parseDoc("s1", serializeDoc(once));
    expect(twice.marks.length).toBe(1);
    expect(twice.marks[0].id).toBe(once.marks[0].id); // stable, not re-minted each open
  });

  it("repairs a nonsense rev rather than propagating it", () => {
    expect(parseDoc("s1", '{"marks":[],"rev":"lots"}').rev).toBe(0);
    expect(parseDoc("s1", '{"marks":[],"rev":-4}').rev).toBe(0);
    expect(parseDoc("s1", '{"marks":[]}').rev).toBe(0);
  });

  it("loadDoc survives a storage layer that throws", () => {
    const broken: MarkStorage = {
      read: () => Promise.reject(new Error("device storage exploded")),
      write: async () => {},
      remove: async () => {},
    };
    return expect(loadDoc("s1", broken)).resolves.toEqual(emptyDoc("s1"));
  });

  // REGRESSION: this used to resolve with no value whether or not the document landed, so a
  // web build at localStorage quota reported success while nothing was ever written and every
  // later edit in the session was lost. It must still not throw — but it must SAY.
  it("saveDoc reports a failing write rather than swallowing it", async () => {
    const broken: MarkStorage = {
      read: async () => null,
      write: () => Promise.reject(new Error("quota")),
      remove: async () => {},
    };
    await expect(saveDoc(emptyDoc("s1"), broken)).resolves.toBe(false);
    await expect(saveDoc(emptyDoc("s1"), fakeStorage())).resolves.toBe(true);
  });
});

describe("load / save against a storage layer", () => {
  it("round-trips through storage keyed by scoreId", async () => {
    const s = fakeStorage();
    const doc = addMark(emptyDoc("hash-abc"), stamp("m1"));
    await saveDoc(doc, s);
    expect(await loadDoc("hash-abc", s)).toEqual(doc);
    // A different score sees its own (empty) document.
    expect(await loadDoc("hash-xyz", s)).toEqual(emptyDoc("hash-xyz"));
  });

  it("markKey namespaces by score id", () => {
    expect(markKey("abc")).toBe("tentacle.marks.abc");
    expect(markKey("abc")).not.toBe(markKey("abd"));
  });
});

// --- following the account --------------------------------------------------

/** A localStorage stand-in for the key moves. `refuse` makes every write throw, the way a
 *  full quota does. */
function fakeKeys(seed: Record<string, string> = {}, refuse = false): KeyStore & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    keys: () => Object.keys(data),
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      if (refuse) throw new Error("QuotaExceededError");
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

const idsIn = (raw: string | undefined): string[] =>
  parseDoc("s1", raw)
    .marks.map((m) => m.id)
    .sort();

describe("moveMarkKeys — the anonymous bucket becoming the account's", () => {
  it("re-files the signed-out marks under the account and leaves nothing behind", () => {
    const s = fakeKeys({ [markKeyFor(null, "s1")]: serializeDoc(addMark(emptyDoc("s1"), stamp("a"))) });
    moveMarkKeys(s, null, "ken");
    expect(Object.keys(s.data)).toEqual([markKeyFor("ken", "s1")]);
    expect(idsIn(s.data[markKeyFor("ken", "s1")])).toEqual(["a"]);
  });

  it("unions with what the account already holds for the score — a move costs nobody a mark", () => {
    const s = fakeKeys({
      [markKeyFor(null, "s1")]: serializeDoc(addMark(emptyDoc("s1"), stamp("anon"))),
      [markKeyFor("ken", "s1")]: serializeDoc(addMark(emptyDoc("s1"), stamp("mine"))),
    });
    moveMarkKeys(s, null, "ken");
    expect(Object.keys(s.data)).toEqual([markKeyFor("ken", "s1")]);
    expect(idsIn(s.data[markKeyFor("ken", "s1")])).toEqual(["anon", "mine"]);
  });

  it("never touches another account's marks — that is the leak being closed", () => {
    const other = serializeDoc(addMark(emptyDoc("s1"), stamp("theirs")));
    const s = fakeKeys({
      [markKeyFor(null, "s1")]: serializeDoc(addMark(emptyDoc("s1"), stamp("a"))),
      [markKeyFor("other", "s1")]: other,
    });
    moveMarkKeys(s, null, "ken");
    expect(s.data[markKeyFor("other", "s1")]).toBe(other);
    expect(idsIn(s.data[markKeyFor("ken", "s1")])).toEqual(["a"]);
  });

  it("keeps the source when the destination refuses the write, rather than losing it", () => {
    const raw = serializeDoc(addMark(emptyDoc("s1"), stamp("a")));
    const s = fakeKeys({ [markKeyFor(null, "s1")]: raw }, true);
    moveMarkKeys(s, null, "ken");
    expect(s.data[markKeyFor(null, "s1")]).toBe(raw);
  });

  it("follows a username change", () => {
    const s = fakeKeys({ [markKeyFor("old", "s1")]: serializeDoc(addMark(emptyDoc("s1"), stamp("a"))) });
    moveMarkKeys(s, "old", "new");
    expect(Object.keys(s.data)).toEqual([markKeyFor("new", "s1")]);
  });
});

describe("purgeMarkKeys — the sign-out purge", () => {
  it("erases one owner's marks and nobody else's", () => {
    const s = fakeKeys({
      [markKeyFor(null, "s1")]: "{}",
      [markKeyFor("ken", "s1")]: "{}",
      [markKeyFor("ken", "s2")]: "{}",
      [markKeyFor("other", "s1")]: "{}",
    });
    purgeMarkKeys(s, "ken");
    expect(Object.keys(s.data).sort()).toEqual([markKeyFor(null, "s1"), markKeyFor("other", "s1")]);
  });

  it("can drop the anonymous bucket alone — the claim prompt's 'that isn't mine'", () => {
    const s = fakeKeys({ [markKeyFor(null, "s1")]: "{}", [markKeyFor("ken", "s1")]: "{}" });
    purgeMarkKeys(s, null);
    expect(Object.keys(s.data)).toEqual([markKeyFor("ken", "s1")]);
  });

  it("keeps a document the account never acknowledged", () => {
    // The purge's premise is that the account restores it on the next sign-in. For a push
    // that never landed that is untrue, and this was the step that destroyed the only copy.
    const s = fakeKeys({
      [markKeyFor("ken", "sent")]: "{}",
      [markKeyFor("ken", "unsent")]: "{}",
    });
    purgeMarkKeys(s, "ken", new Set(["unsent"]));
    expect(Object.keys(s.data)).toEqual([markKeyFor("ken", "unsent")]);
  });
});

describe("createSaver.drop", () => {
  it("forgets the queued document without ever writing it", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn();
      const saver = createSaver(write);
      saver.queue(emptyDoc("s1"));
      saver.drop();
      expect(saver.pending()).toBe(false);
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS * 2);
      await saver.flush();
      expect(write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// --- debounced saving -------------------------------------------------------

describe("createSaver", () => {
  it("coalesces a burst into a single write of the LAST document", async () => {
    vi.useFakeTimers();
    try {
      const written: MarkDoc[] = [];
      const saver = createSaver((d) => void written.push(d), SAVE_DEBOUNCE_MS);

      // Simulate a stroke: one mutation per pointermove.
      let doc = emptyDoc("s1");
      for (let i = 0; i < 20; i++) {
        doc = addMark(doc, stamp(`m${i}`));
        saver.queue(doc);
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(written).toHaveLength(0); // nothing written mid-stroke
      expect(saver.pending()).toBe(true);

      // Async variant: the write is chained on a promise, so the microtask queue has to
      // drain before it has actually happened.
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      expect(written).toHaveLength(1);
      expect(written[0].marks).toHaveLength(20); // the final state, not an intermediate
      expect(saver.pending()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flush writes immediately without waiting out the debounce", async () => {
    const written: MarkDoc[] = [];
    const saver = createSaver((d) => void written.push(d), 60_000); // never fires on its own
    const doc = addMark(emptyDoc("s1"), stamp("m1"));
    saver.queue(doc);

    await saver.flush();
    expect(written).toEqual([doc]); // this is the unmount / backgrounding path
    expect(saver.pending()).toBe(false);
  });

  it("flush is idempotent and safe when idle", async () => {
    const written: MarkDoc[] = [];
    const saver = createSaver((d) => void written.push(d), 60_000);
    await saver.flush(); // nothing queued
    saver.queue(addMark(emptyDoc("s1"), stamp("m1")));
    await saver.flush();
    await saver.flush(); // already written; must not write twice
    expect(written).toHaveLength(1);
  });

  it("flush awaits the underlying async write", async () => {
    let resolved = false;
    const saver = createSaver(
      () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            resolved = true;
            r();
          }, 5),
        ),
      60_000,
    );
    saver.queue(emptyDoc("s1"));
    await saver.flush();
    expect(resolved).toBe(true); // otherwise unmount returns before the bytes land
  });

  it("serializes writes so an older document can never land last", async () => {
    const order: number[] = [];
    // First write is slow, second is fast: unserialized, the fast one would finish first.
    const saver = createSaver(
      (d) =>
        new Promise<void>((r) =>
          setTimeout(
            () => {
              order.push(d.rev);
              r();
            },
            d.rev === 1 ? 20 : 1,
          ),
        ),
      60_000,
    );
    const first = addMark(emptyDoc("s1"), stamp("m1")); // rev 1
    saver.queue(first);
    const p1 = saver.flush();
    const second = addMark(first, stamp("m2")); // rev 2
    saver.queue(second);
    const p2 = saver.flush();
    await Promise.all([p1, p2]);
    expect(order).toEqual([1, 2]);
  });

  it("a write that rejects does not wedge later writes", async () => {
    const written: number[] = [];
    let fail = true;
    const saver = createSaver((d) => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error("quota"));
      }
      written.push(d.rev);
    }, 60_000);

    saver.queue(addMark(emptyDoc("s1"), stamp("m1")));
    await saver.flush(); // rejects internally
    saver.queue(addMark(emptyDoc("s1"), stamp("m2")));
    await saver.flush();
    expect(written).toEqual([1]); // the chain recovered
  });

  it("does not write anything when nothing was ever queued", async () => {
    vi.useFakeTimers();
    try {
      const s = fakeStorage();
      const saver = createSaver((d) => saveDoc(d, s), SAVE_DEBOUNCE_MS);
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 3);
      expect(s.writes).toBe(0);
      expect(saver.pending()).toBe(false);
      await saver.flush(); // flushing an idle saver must not invent a write either
      expect(s.writes).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
