/**
 * The mark document: mutation, undo/redo, and the storage that has to not lose a
 * student's fingerings.
 *
 * WHY THIS IS A SEPARATE, DOM-FREE MODULE: the annotation surface is a canvas plus
 * pointer handlers, and React components cannot be unit-tested in this project (no
 * jsdom). Everything that can silently destroy work — a mutation that aliases the
 * previous array, an undo stack that grows without bound, a parser that drops a mark
 * it doesn't recognise — lives here, in functions a test can hammer. The component is
 * left holding only what genuinely needs a DOM.
 *
 * EVERY MUTATION IS PURE AND COPIES. Undo is implemented as snapshots of whole
 * documents, which is only affordable because mutations never touch the `Mark` objects
 * themselves — a new doc shares every unchanged mark with its predecessor, so a
 * snapshot costs one array of pointers, not a deep clone of the page.
 *
 * UNKNOWN ID IS A NO-OP, NOT A THROW. Ids go stale legitimately: object-level erase can
 * land between a pointerdown and the edit it triggers, and a teacher's layer can be
 * re-synced underneath the student. Throwing there takes down the render of a document
 * that is otherwise perfectly intact. Doing nothing loses one edit at worst. A no-op
 * returns the SAME doc reference (not a fresh one with a bumped rev), which is also how
 * `commit` knows there is nothing worth pushing onto the undo stack.
 *
 * FORWARD COMPATIBILITY IS A HARD REQUIREMENT, NOT A NICETY. A teacher on a newer build
 * writes a mark kind this build has never heard of; the student opens it on an older
 * build. If load-then-save round-trips through a strict parser, the teacher's marks are
 * gone and nobody finds out until the lesson. So the parser validates only what it must
 * (a mark is an object with a string id) and preserves everything else — unknown mark
 * kinds, unknown anchor kinds, unknown fields on known marks, unknown top-level document
 * fields — byte-for-byte through a load/save cycle. The cost is that garbage in a corrupt
 * file survives too, which is the right side of that trade.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { create } from "zustand";
import { accountScope } from "../../state/accountScope.ts";
import { addTombstones, mergeDocs, parseTombstones } from "./markMerge.ts";
import {
  MARK_ACCOUNTS_FOLDER,
  MARK_FS_FOLDER,
  markFileFor,
  markKeyFor,
  ownerFolder,
  scoreIdOfFile,
  scoreIdsOf,
} from "./markScope.ts";
import { keptScanIdsFor } from "../keptScans.ts";
import { forgetPending, movePending, pendingFor } from "./markPending.ts";
import { createMarkSync } from "./markSync.ts";
import { emptyDoc, type Mark, type MarkDoc } from "./types.ts";

// --- constants: the open decisions, named -----------------------------------

/**
 * How many documents deep undo goes.
 *
 * Snapshots share their unchanged `Mark` objects (mutations copy the array, never the
 * marks), so one entry is an array of pointers plus a small header — a 300-mark page
 * costs on the order of 2.5KB per snapshot, i.e. ~125KB for a full stack. That is
 * nothing next to a single page of the scan it annotates, so the bound exists to stop
 * an unbounded leak across a long practice session, not to save meaningful memory.
 * 50 is chosen against behaviour: annotating is a stream of small deliberate marks, and
 * nobody undoes 50 of them — past a few steps users reach for erase instead.
 */
export const HISTORY_LIMIT = 50;

/**
 * How long writes are coalesced, in ms.
 *
 * An ink stroke fires a mutation per pointermove; persisting each one would put a JSON
 * serialize + storage write on the drag path and make the stroke stutter. 400ms is long
 * enough that a continuous stroke, and a burst of stamps tapped in quick succession,
 * collapse into a single write, and short enough that the window in which an unexpected
 * process kill could lose work stays under half a second. Nothing user-visible waits on
 * this timer: every exit path (`flush`, backgrounding, switching scores) writes
 * immediately rather than waiting it out.
 */
export const SAVE_DEBOUNCE_MS = 400;

/**
 * How long UPLOADS to the account are coalesced, in ms.
 *
 * An order of magnitude above the local write, because the two guard against different
 * risks. Losing a stroke to a process kill is unacceptable, so the disk write is eager.
 * Losing the last three seconds of uploads is not: the device still holds the document
 * and pushes it on the next flush or open. At 400ms a single scribbled fingering would be
 * a dozen requests; 3s folds a burst of stamps, and a whole ink stroke, into one.
 *
 * Lives here beside `SAVE_DEBOUNCE_MS` — the two are only meaningful in comparison — and
 * is passed INTO `createMarkSync` rather than read from it, which is what keeps the
 * import cycle between these two modules free of a top-level read. See `MarkSyncDeps`.
 */
export const PUSH_DEBOUNCE_MS = 3000;

/**
 * Fields `updateMark` refuses to patch.
 *
 * `id` is the unit of erase and the key every other lookup uses, so letting a patch
 * change it turns a live mark into an unreachable one. `kind` selects which fields the
 * rest of the union requires; changing it in place would produce, say, an "ink" mark
 * with no `points`, which is a crash in the renderer rather than an edit. Both are
 * dropped from the patch silently — the alternative is a throw, and the reasoning under
 * "unknown id" applies just as much here.
 */
const IMMUTABLE_MARK_FIELDS = ["id", "kind"] as const;

// --- mutation ---------------------------------------------------------------

/** Next revision of `doc` with `marks` replaced. `rev` is a monotonic version counter
 *  (see `undo` for why it only ever goes up), so a later sync layer can order writes. */
function next(doc: MarkDoc, marks: Mark[]): MarkDoc {
  return { ...doc, marks, rev: doc.rev + 1 };
}

/** Append a mark. Newest last, which is also paint order: later marks draw on top. */
export function addMark(doc: MarkDoc, m: Mark): MarkDoc {
  return next(doc, [...doc.marks, m]);
}

/**
 * Next revision with `marks` replaced AND the erased ids tombstoned.
 *
 * Every erase goes through here so none can forget to leave a trace: without a tombstone
 * the union in `markMerge.ts` treats the gap as "the other device has a mark I lack" and
 * hands the erased mark back, days later, on the other device. That failure is invisible
 * at the moment it is caused, so the record has to be automatic rather than remembered.
 */
function erased(doc: MarkDoc, marks: Mark[], ids: readonly string[]): MarkDoc {
  return { ...next(doc, marks), deleted: addTombstones(doc, ids, Date.now()) };
}

/** Remove one mark by id. Unknown id returns `doc` unchanged (same reference). */
export function removeMark(doc: MarkDoc, id: string): MarkDoc {
  const marks = doc.marks.filter((m) => m.id !== id);
  return marks.length === doc.marks.length ? doc : erased(doc, marks, [id]);
}

/** Remove several marks in one revision — what an eraser drag produces. Ids that match
 *  nothing are ignored; if none match, `doc` comes back unchanged. */
export function removeMarks(doc: MarkDoc, ids: readonly string[]): MarkDoc {
  const kill = new Set(ids);
  const marks = doc.marks.filter((m) => !kill.has(m.id));
  if (marks.length === doc.marks.length) return doc;
  // Tombstone only what was actually here: ids that matched nothing are not erases, and
  // recording them would suppress a mark of that id arriving later from another device.
  const gone = doc.marks.filter((m) => kill.has(m.id)).map((m) => m.id);
  return erased(doc, marks, gone);
}

/**
 * One mark swapped for what a precision erase left of it.
 *
 * `with` is empty when the eraser covered the whole stroke, one when it trimmed an end, and
 * several when it cut a hole in the middle — see `erasePrecise.precisionErase`, which
 * produces exactly this.
 */
export interface MarkSplice {
  id: string;
  with: readonly Mark[];
  /**
   * Skip the tombstone for `id`.
   *
   * Set ONLY for an id this device minted moments ago and has not yet pushed anywhere — the
   * intermediate pieces a single eraser drag makes and immediately re-cuts. No other device
   * can hand such an id back, so a tombstone for it records an erase nobody could undo,
   * while the drag would otherwise leave one tombstone per pointermove: hundreds of dead
   * entries in a document that syncs, for a gesture the user experiences as one erase.
   *
   * Wrong-way risk is the reason it is opt-in and named for the precondition rather than
   * for the saving: a skipped tombstone on an id that HAS been shared is the resurrection
   * bug `Tombstone` exists to prevent.
   */
  unshared?: boolean;
}

/**
 * Replace marks IN PLACE, each with zero or more successors, in one revision.
 *
 * IN PLACE is the whole reason this exists rather than an erase followed by adds. Marks
 * render in document order and tape specifically exists to cover what came before it, so
 * appending the pieces of a cut stroke would lift them above the tape laid over them — a
 * silent re-layering of the page as a side effect of erasing. Splicing keeps every piece
 * exactly where its parent was.
 *
 * Ids that match nothing are ignored, and an edit list that changes nothing returns `doc`
 * itself — the same-reference no-op convention `commit` and the store's `apply` key off.
 * Every id that genuinely leaves the document is tombstoned (unless `unshared`), by the
 * same rule and for the same reason as `removeMarks`.
 */
export function spliceMarks(doc: MarkDoc, edits: readonly MarkSplice[]): MarkDoc {
  if (edits.length === 0) return doc;
  const byId = new Map<string, MarkSplice>();
  for (const e of edits) if (e && e.id) byId.set(e.id, e);
  if (byId.size === 0) return doc;

  const marks: Mark[] = [];
  const gone: string[] = [];
  // An id can only be tombstoned if it is not also arriving as a successor — a caller that
  // reuses one (this build's does not; see `precisionErase`) must not have it suppressed.
  const kept = new Set<string>();
  for (const e of byId.values()) for (const m of e.with) if (m && m.id) kept.add(m.id);

  for (const m of doc.marks) {
    const e = byId.get(m.id);
    if (!e) {
      marks.push(m);
      continue;
    }
    if (!kept.has(m.id) && !e.unshared) gone.push(m.id);
    for (const piece of e.with) marks.push(piece);
  }
  // Same-reference no-op test as `replaceMarks`: an edit whose successors ARE the marks it
  // replaces changed nothing, and must not cost a history entry or a write.
  if (marks.length === doc.marks.length && marks.every((m, i) => m === doc.marks[i])) return doc;
  return gone.length > 0 ? erased(doc, marks, gone) : next(doc, marks);
}

/**
 * Replace the whole mark list in one revision — what the size-unlock migration commits, so
 * a re-anchoring of fifty strokes is ONE history step and one undo restores the pixel
 * originals. An identical list (same length, same references — what a migration with nothing
 * to migrate produces) returns `doc` itself, the same-reference no-op convention `commit`
 * and the store's `apply` key off to skip history and storage.
 */
export function replaceMarks(doc: MarkDoc, marks: Mark[]): MarkDoc {
  if (marks.length === doc.marks.length && marks.every((m, i) => m === doc.marks[i])) return doc;
  return next(doc, marks);
}

/**
 * Patch one mark in place. Unknown id is a no-op; `id` and `kind` in the patch are
 * ignored (see IMMUTABLE_MARK_FIELDS).
 *
 * The patch is stamped with `editedAt`, never with `at`: `at` is draw time and carries the
 * paint order (see `markMerge.byDrawOrder`), while the merge needs to know this copy is the
 * newer one or the edit loses to the other device's original on a tie (`markMerge.pickMark`).
 */
export function updateMark(doc: MarkDoc, id: string, patch: Partial<Mark>): MarkDoc {
  const i = doc.marks.findIndex((m) => m.id === id);
  if (i < 0) return doc;
  const clean: Record<string, unknown> = { ...patch };
  for (const f of IMMUTABLE_MARK_FIELDS) delete clean[f];
  // Safe by construction: `kind` is preserved from the existing mark, so the union
  // discriminant and the fields it implies stay consistent.
  const merged = { ...doc.marks[i], ...clean, editedAt: Date.now() } as Mark;
  const marks = doc.marks.slice();
  marks[i] = merged;
  return next(doc, marks);
}

// --- queries ----------------------------------------------------------------

/** Marks matching a predicate, in paint order. The general query the renderer and the
 *  hit-tester both narrow from. */
export function marksAt(doc: MarkDoc, pred: (m: Mark) => boolean): Mark[] {
  return doc.marks.filter(pred);
}

/** One mark by id, or undefined. */
export function findMark(doc: MarkDoc, id: string): Mark | undefined {
  return doc.marks.find((m) => m.id === id);
}

/** Marks anchored to an engraved measure (note + region anchors), optionally one staff.
 *  This is the per-measure lookup the OSMD overlay does once per rendered measure. */
export function marksInMeasure(doc: MarkDoc, measure: number, staff?: number): Mark[] {
  return marksAt(doc, (m) => {
    const a = m.anchor;
    if (a.kind !== "note" && a.kind !== "region") return false;
    return a.measure === measure && (staff === undefined || a.staff === staff);
  });
}

/** Marks anchored to a raster page of a PDF/scan. */
export function marksOnPage(doc: MarkDoc, page: number): Mark[] {
  return marksAt(doc, (m) => m.anchor.kind === "pixel" && m.anchor.page === page);
}

// --- history ----------------------------------------------------------------

export interface History {
  past: MarkDoc[];
  present: MarkDoc;
  future: MarkDoc[];
}

export const emptyHistory = (present: MarkDoc): History => ({ past: [], present, future: [] });

/**
 * Push a new document as the present.
 *
 * A commit that changes nothing (a no-op mutation returning the same reference) is
 * dropped, so a stale-id erase can't quietly fill the undo stack with duplicates of the
 * current state and push real history off the end of the bound.
 *
 * Redo is cleared, per the usual contract: once you edit from a rewound state the
 * branch you rewound past is unreachable, and keeping it offers the user a redo that
 * would silently discard what they just did.
 */
export function commit(h: History, doc: MarkDoc): History {
  if (doc === h.present) return h;
  const past = [...h.past, h.present];
  // Bound from the OLD end: the most recent HISTORY_LIMIT steps are the ones anyone
  // will actually reach for.
  return { past: past.slice(-HISTORY_LIMIT), present: doc, future: [] };
}

/**
 * Move the present WITHOUT pushing a history step — the rest of one continuous gesture.
 *
 * WHY A DRAG CANNOT BE ONE STEP PER SAMPLE. An eraser drag mutates the document on every
 * pointermove it touches ink on: dozens of revisions for one sweep of the hand. Committed
 * individually they are dozens of undo steps, so undoing "that erase" means tapping undo
 * thirty times — and, worse, thirty samples of one drag push the `HISTORY_LIMIT` bound and
 * throw away every genuine step before it. The precision eraser makes this acute (it edits
 * on nearly every sample rather than only when it meets a new stroke), but the fix is the
 * same for both erasers, so both use it.
 *
 * Redo is cleared for the same reason `commit` clears it: this IS an edit, it just belongs
 * to the step already on the stack.
 */
export function amend(h: History, doc: MarkDoc): History {
  if (doc === h.present) return h;
  return { past: h.past, present: doc, future: [] };
}

/**
 * Fold a document that arrived from the ACCOUNT into the present — and into every
 * snapshot on both sides of it — without adding a history step.
 *
 * WHY A MERGE CANNOT BE AN UNDO STEP. Undo means "take back what I did", and the other
 * device's marks are not something this player did. Committed as a step, a pull lights the
 * Undo button on a document nobody has touched, and one extra tap of a habitual double-tap
 * restores the pre-merge snapshot: the other device's marks are gone from the screen, and
 * — because that snapshot predates the merge — so are its tombstones. The store records
 * the restored document like any edit and pushes it under the revision the merge push had
 * just acknowledged, so the account accepts it, and a lesson's markings that existed only
 * on the account now exist nowhere.
 *
 * Folding the same document into every snapshot is what makes undo mean the same thing
 * before and after a pull: stepping back removes only this device's edit and keeps
 * everything the account contributed, erases included. A snapshot the fold leaves
 * unchanged keeps its reference, so `mergeDocs`'s no-op convention still holds and a
 * merge that brought nothing new costs neither a render nor a write.
 */
export function absorb(h: History, fn: (doc: MarkDoc) => MarkDoc): History {
  const present = fn(h.present);
  if (present === h.present) return h;
  return { past: h.past.map(fn), present, future: h.future.map(fn) };
}

/**
 * Step back one edit.
 *
 * The restored document gets a FRESH rev rather than the rev it had when it was current.
 * `rev` is documented in types.ts as the hook a sync layer hangs off, and a counter that
 * goes 4 → 3 → 4-but-different-content is worse than useless to one: two devices would
 * see the same rev on divergent documents and pick a winner at random. Making undo move
 * rev forward keeps it a strictly monotonic "this is the Nth state this document has
 * been in", which is what ordering writes actually needs. Tests compare `marks`, not
 * `rev`, when asserting that undo restored a state.
 */
export function undo(h: History): History {
  if (h.past.length === 0) return h;
  const past = h.past.slice(0, -1);
  const restored = h.past[h.past.length - 1];
  return {
    past,
    present: { ...restored, rev: h.present.rev + 1 },
    future: [h.present, ...h.future].slice(0, HISTORY_LIMIT),
  };
}

/** Step forward one undone edit. Same fresh-rev rule as `undo`. */
export function redo(h: History): History {
  if (h.future.length === 0) return h;
  const [restored, ...future] = h.future;
  return {
    past: [...h.past, h.present].slice(-HISTORY_LIMIT),
    present: { ...restored, rev: h.present.rev + 1 },
    future,
  };
}

export const canUndo = (h: History): boolean => h.past.length > 0;
export const canRedo = (h: History): boolean => h.future.length > 0;

// --- serialization ----------------------------------------------------------

/** Storage key for a score's marks, for the account signed in right now. Keyed by
 *  `scoreId` — the content hash from state/useImports.ts — which is exactly why
 *  re-importing the same PDF inherits its markings instead of orphaning them; and by the
 *  owner, which is why the next student on a shared iPad does not (see markScope.ts). */
export const markKey = (scoreId: string): string => markKeyFor(accountScope.owner(), scoreId);

export function serializeDoc(doc: MarkDoc): string {
  return JSON.stringify(doc);
}

/**
 * Prefix for an id minted to rescue a mark that arrived without a usable one.
 *
 * Recognisable on sight in stored JSON, which matters when someone is working out where a
 * malformed document came from.
 */
const RECOVERED_ID_PREFIX = "recovered-";

/**
 * Parse stored JSON into a document, preserving anything this build doesn't understand.
 *
 * Deliberately permissive: absent, unparseable, or structurally wrong input yields an
 * empty doc for `scoreId` rather than throwing, because the only alternative at this
 * layer is an annotation surface that refuses to open at all. Everything about a mark,
 * known or not, passes through untouched.
 *
 * IDS ARE REPAIRED, NOT USED AS A FILTER. An entry needs a unique string `id` — that is what
 * erase, update and hit-testing key on, and without one a mark is an unremovable ghost. The
 * previous behaviour was to DROP such entries, which is worse than the problem it solved:
 * `loadDoc` returned a document quietly missing marks and the next save wrote the truncated
 * version back, so one malformed field deleted a student's work permanently and silently.
 * A drawn mark with a broken id is still a drawn mark, so it gets an id instead — minted
 * deterministically from its position, and de-duplicated, since two marks sharing an id would
 * make erasing one erase both. `parseDocWithLoss` reports how many needed the repair.
 */
export function parseDoc(scoreId: string, raw: string | null | undefined): MarkDoc {
  return parseDocWithLoss(scoreId, raw).doc;
}

/**
 * `parseDoc`, plus what had to be repaired — the diagnostic hook. Separate so the common call
 * site stays a one-liner and nothing is forced to handle a tuple it does not care about.
 */
export function parseDocWithLoss(
  scoreId: string,
  raw: string | null | undefined,
): { doc: MarkDoc; repairedIds: number; droppedEntries: number } {
  const nothing = { doc: emptyDoc(scoreId), repairedIds: 0, droppedEntries: 0 };
  if (!raw) return nothing;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return nothing;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return nothing;
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.marks)) return nothing;

  let repairedIds = 0;
  let droppedEntries = 0;
  const seen = new Set<string>();
  const marks: Mark[] = [];
  obj.marks.forEach((m, i) => {
    // A non-object is not a mark under any reading — there is nothing to keep.
    if (typeof m !== "object" || m === null || Array.isArray(m)) {
      droppedEntries++;
      return;
    }
    const entry = m as Record<string, unknown>;
    const id = entry.id;
    const usable = typeof id === "string" && id.length > 0 && !seen.has(id);
    if (usable) {
      seen.add(id as string);
      marks.push(entry as unknown as Mark);
      return;
    }
    let fresh = `${RECOVERED_ID_PREFIX}${i}`;
    for (let n = 0; seen.has(fresh); n++) fresh = `${RECOVERED_ID_PREFIX}${i}-${n}`;
    seen.add(fresh);
    repairedIds++;
    marks.push({ ...entry, id: fresh } as unknown as Mark);
  });
  const rev = typeof obj.rev === "number" && Number.isFinite(obj.rev) && obj.rev >= 0 ? obj.rev : 0;
  // Spread `obj` first so unknown TOP-LEVEL fields from a future version survive too,
  // then pin the fields this build owns. `scoreId` comes from the key, not the
  // payload: the key is where the file was found, so it is the truth.
  const doc: MarkDoc = { ...obj, scoreId, marks, rev } as MarkDoc;
  // Tombstones are normalized rather than passed through: they SUPPRESS marks during a
  // merge, so a malformed entry here silently hides someone's work. An absent or unusable
  // list means "nothing erased", and the field is dropped entirely rather than left as an
  // empty array, so a document with no erases serializes exactly as it did before.
  const deleted = parseTombstones(obj.deleted);
  if (deleted) doc.deleted = deleted;
  else delete doc.deleted;
  return { doc, repairedIds, droppedEntries };
}

// --- storage ----------------------------------------------------------------

const native = Capacitor.isNativePlatform();

/**
 * The two tiers. Unlike `state/useImports.ts` — whose payloads are multi-megabyte PDFs
 * and therefore need Cache Storage / base64 on the web — a mark document is a few KB of
 * text, and that changes the right answer in two ways:
 *
 *  - The web tier is localStorage, not Cache Storage, because it is SYNCHRONOUS. The
 *    hard requirement here is "a save cannot be lost to backgrounding", and a promise
 *    queued in a `pagehide` handler is not guaranteed to be allowed to finish, whereas a
 *    synchronous `setItem` has already happened by the time the handler returns.
 *  - On native, localStorage is written as well as the filesystem, for the same reason:
 *    the WKWebView can be suspended mid-`Filesystem.writeFile`. localStorage is the hot,
 *    always-current tier; the file is the durable one that survives a webview data purge.
 *    Reads take whichever tier has the higher `rev`, so a write that only made it to one
 *    of them still wins on the next open.
 */
export interface MarkStorage {
  read(scoreId: string): Promise<string | null>;
  write(scoreId: string, raw: string): Promise<void>;
  remove(scoreId: string): Promise<void>;
}

function localRead(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** Did the write land? Reported rather than swallowed — see `write` below. */
function localWrite(key: string, raw: string): boolean {
  try {
    localStorage.setItem(key, raw);
    return true;
  } catch {
    return false; // quota / unavailable / private mode
  }
}

/** One file of the durable tier, or null when it was never written (or the tier is off). */
async function readText(path: string): Promise<string | null> {
  try {
    const r = await Filesystem.readFile({
      path,
      directory: Directory.Data,
      encoding: Encoding.UTF8, // JSON is text: the UTF-8 path, not the base64 one
    });
    return typeof r.data === "string" ? r.data : null;
  } catch {
    return null; // never written, or removed out from under us
  }
}

/**
 * The device's two tiers, addressed for ONE owner (`null` is the signed-out device).
 *
 * The owner is fixed when the storage is made rather than looked up on every call, because
 * the writes are debounced: a save queued by the account that is signing out lands up to
 * 400ms later, by which time the active scope may already belong to the next person — and a
 * write that asked "whose scope is it now?" would file the leaving account's marks under the
 * arriving one. Capturing the owner with the document makes each write land where the edit
 * was made. See markScope.ts for the addresses.
 */
export function storageFor(owner: string | null): MarkStorage {
  return {
    async read(scoreId) {
      const local = localRead(markKeyFor(owner, scoreId));
      if (!native) return local;
      const file = await readText(markFileFor(owner, scoreId));
      if (local === null) return file;
      if (file === null) return local;
      // Both tiers present: newer rev wins. Parsing twice here is a few KB of work once
      // per document open, which is cheaper than being wrong about which one is current.
      return parseDoc(scoreId, file).rev > parseDoc(scoreId, local).rev ? file : local;
    },

    /**
     * Throws when NO tier accepted the document.
     *
     * That throw is the fix for the quietest failure this feature had. On the web there is no
     * filesystem tier at all, so a `QuotaExceededError` meant the write simply never happened —
     * yet `saveDoc` resolved, the store reported success, and every edit for the rest of the
     * session was lost the moment the reader was reopened. A partial success (one tier of two on
     * native) is fine and stays silent: reads take whichever tier has the higher `rev`, so the
     * document is still safe. Only "nowhere at all" is an error, and it is the caller's job to
     * tell the user, because this layer cannot.
     */
    async write(scoreId, raw) {
      // Synchronous first, so backgrounding can't lose it.
      const localOk = localWrite(markKeyFor(owner, scoreId), raw);
      if (!native) {
        if (!localOk) throw new Error("marks could not be saved: local storage refused the write");
        return;
      }
      try {
        await Filesystem.writeFile({
          path: markFileFor(owner, scoreId),
          data: raw,
          directory: Directory.Data,
          encoding: Encoding.UTF8,
          recursive: true,
        });
      } catch (err) {
        // localStorage already holds it; the file tier catches up on the next save — UNLESS
        // localStorage refused too, in which case the document is nowhere.
        if (!localOk) throw err instanceof Error ? err : new Error("marks could not be saved");
      }
    },

    async remove(scoreId) {
      try {
        localStorage.removeItem(markKeyFor(owner, scoreId));
      } catch {
        /* unavailable */
      }
      if (!native) return;
      try {
        await Filesystem.deleteFile({ path: markFileFor(owner, scoreId), directory: Directory.Data });
      } catch {
        /* already gone */
      }
    },
  };
}

/** The active account's storage, resolved per call — for one-shot callers (a library action
 *  re-keying marks between ids) that hold no document across a change of account. */
export const deviceStorage: MarkStorage = {
  read: (scoreId) => storageFor(accountScope.owner()).read(scoreId),
  write: (scoreId, raw) => storageFor(accountScope.owner()).write(scoreId, raw),
  remove: (scoreId) => storageFor(accountScope.owner()).remove(scoreId),
};

// --- following the account --------------------------------------------------

/** The slice of localStorage the key moves need. Injectable, so the arithmetic is testable
 *  without a DOM — the file tier below is the same steps against Filesystem. */
export interface KeyStore {
  keys(): string[];
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const liveKeyStore = (): KeyStore | null => {
  try {
    if (typeof localStorage === "undefined") return null;
    return {
      keys: () => Object.keys(localStorage),
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => localStorage.setItem(k, v),
      removeItem: (k) => localStorage.removeItem(k),
    };
  } catch {
    return null;
  }
};

/** Two copies of one score's document, one per owner, folded into one — the same union the
 *  account lane uses, so a move never costs either side a mark. */
const foldRaw = (scoreId: string, have: string | null, raw: string): string =>
  have === null ? raw : serializeDoc(mergeDocs(parseDoc(scoreId, have), parseDoc(scoreId, raw)));

/**
 * Re-file every document `from` holds under `to`. What `to` already has for the same score
 * is unioned with it, never overwritten. A source that cannot be re-filed (quota) is left
 * where it is rather than deleted, so the worst case is a document still under the old
 * owner — not one gone from both.
 */
export function moveMarkKeys(store: KeyStore, from: string | null, to: string | null): void {
  if (from === to) return;
  for (const scoreId of scoreIdsOf(store.keys(), from)) {
    const src = markKeyFor(from, scoreId);
    const raw = store.getItem(src);
    if (raw !== null) {
      const dst = markKeyFor(to, scoreId);
      try {
        store.setItem(dst, foldRaw(scoreId, store.getItem(dst), raw));
      } catch {
        continue;
      }
    }
    store.removeItem(src);
  }
}

/** Delete every document `owner` holds, except the score ids in `keep` — the ones the
 *  account has never acknowledged, which the purge would otherwise destroy outright
 *  (see markPending.ts). */
export function purgeMarkKeys(store: KeyStore, owner: string | null, keep?: ReadonlySet<string>): void {
  for (const scoreId of scoreIdsOf(store.keys(), owner)) {
    if (keep?.has(scoreId)) continue;
    store.removeItem(markKeyFor(owner, scoreId));
  }
}

/** The score ids `owner` has a file for. The `u/` folder of account folders sits beside the
 *  anonymous files, which is why entries are filtered by type and not just by name. */
async function listMarkFiles(owner: string | null): Promise<string[]> {
  try {
    const { files } = await Filesystem.readdir({
      path: owner ? ownerFolder(owner) : MARK_FS_FOLDER,
      directory: Directory.Data,
    });
    const ids: string[] = [];
    for (const f of files) {
      if (f.type !== "file") continue;
      const id = scoreIdOfFile(f.name);
      if (id) ids.push(id);
    }
    return ids;
  } catch {
    return []; // never created, or FS unavailable
  }
}

/** `moveMarkKeys` for the file tier. Best-effort, like every file operation here. */
async function moveMarkFiles(from: string | null, to: string | null): Promise<void> {
  if (!native || from === to) return;
  for (const scoreId of await listMarkFiles(from)) {
    const src = markFileFor(from, scoreId);
    try {
      const raw = await readText(src);
      if (raw !== null) {
        const dst = markFileFor(to, scoreId);
        await Filesystem.writeFile({
          path: dst,
          data: foldRaw(scoreId, await readText(dst), raw),
          directory: Directory.Data,
          encoding: Encoding.UTF8,
          recursive: true,
        });
      }
      await Filesystem.deleteFile({ path: src, directory: Directory.Data });
    } catch {
      /* left under the old owner for the next attempt */
    }
  }
}

/** `purgeMarkKeys` for the file tier. */
async function purgeMarkFiles(owner: string | null, keep?: ReadonlySet<string>): Promise<void> {
  if (!native) return;
  if (owner && !keep?.size) {
    try {
      await Filesystem.rmdir({ path: ownerFolder(owner), directory: Directory.Data, recursive: true });
    } catch {
      /* never created */
    }
    return;
  }
  for (const scoreId of await listMarkFiles(owner)) {
    if (keep?.has(scoreId)) continue;
    try {
      await Filesystem.deleteFile({ path: markFileFor(owner, scoreId), directory: Directory.Data });
    } catch {
      /* already gone */
    }
  }
}

/** The accounts with a mark folder on this device — the file tier's half of "every owner",
 *  which localStorage answers by parsing its keys. */
async function listMarkOwners(): Promise<string[]> {
  if (!native) return [];
  try {
    const { files } = await Filesystem.readdir({
      path: MARK_ACCOUNTS_FOLDER,
      directory: Directory.Data,
    });
    return files.filter((f) => f.type === "directory").map((f) => decodeURIComponent(f.name));
  } catch {
    return []; // never created, or FS unavailable
  }
}

/** Both tiers: everything `from` holds becomes `to`'s. */
function adoptMarks(from: string | null, to: string | null): void {
  const store = liveKeyStore();
  if (store) moveMarkKeys(store, from, to);
  // The documents change owner; whether the account has them does not, so their unsynced
  // marker travels with them (otherwise absorbing a signed-out pile would make it look
  // backed up the moment it moved).
  movePending(from, to);
  void moveMarkFiles(from, to);
}

/**
 * What a purge of `owner`'s marks must leave: the documents the account has never
 * acknowledged (markPending) and the markings of every scan the account never took
 * (library/keptScans) — the scan's bytes are being kept for that account, and a scan
 * that came back with its fingerings gone was not kept in any sense the player would
 * recognise. Both sets are addressed to `owner`, so nobody else can read what stays.
 */
function keptMarksFor(owner: string | null): Set<string> {
  return new Set([...pendingFor(owner), ...keptScanIdsFor(owner)]);
}

/**
 * Both tiers: everything `owner` holds is erased — except what the account has never
 * acknowledged, and the marks of the scans it never took.
 *
 * The sign-out purge exists so a shared device leaves nothing for the next person, and it
 * is safe only because the account holds a copy. For a document that never reached the
 * account that premise is false, and this used to delete the only copy there was. What
 * stays behind is addressed to `owner` (markScope.ts), so nobody else can read it, and it
 * pushes itself up on the next open once there is a network again (markSync).
 */
function purgeMarks(owner: string | null): void {
  const keep = keptMarksFor(owner);
  const store = liveKeyStore();
  if (store) purgeMarkKeys(store, owner, keep);
  void purgeMarkFiles(owner, keep);
}

/**
 * Every owner's mark FILES, minus the unsynced ones and the ones `alsoKeep` names — the
 * file half of purgeLibrary's sign-out sweep, which used to `rmdir` the whole tree (its
 * localStorage half is a key filter over there). `alsoKeep` is the purge's answer for
 * the scans set aside per account (library/keptScans), passed in rather than read here
 * so both halves of that sweep spare exactly the same documents. Exported for that one
 * caller.
 */
export async function purgeAllMarkFiles(
  alsoKeep: (owner: string | null, scoreId: string) => boolean = () => false,
): Promise<void> {
  if (!native) return;
  const keepFor = async (owner: string | null): Promise<Set<string>> => {
    const keep = new Set(pendingFor(owner));
    for (const scoreId of await listMarkFiles(owner)) if (alsoKeep(owner, scoreId)) keep.add(scoreId);
    return keep;
  };
  await purgeMarkFiles(null, await keepFor(null));
  for (const owner of await listMarkOwners()) {
    await purgeMarkFiles(owner, await keepFor(owner));
  }
}

/** Read a document. Missing or corrupt storage yields an empty doc — never a throw. */
export async function loadDoc(scoreId: string, storage: MarkStorage = deviceStorage): Promise<MarkDoc> {
  try {
    return parseDoc(scoreId, await storage.read(scoreId));
  } catch {
    return emptyDoc(scoreId);
  }
}

/**
 * Write a document immediately. Prefer `createSaver` on the edit path.
 *
 * Returns whether it landed instead of swallowing the failure. "Nothing useful to do" was the
 * old comment and it was wrong by one thing: there is always something useful to do about a
 * save that did not happen, namely say so. A student who is told can screenshot the page or
 * free some space; a student who is not told loses the lesson's markings.
 */
export async function saveDoc(doc: MarkDoc, storage: MarkStorage = deviceStorage): Promise<boolean> {
  try {
    await storage.write(doc.scoreId, serializeDoc(doc));
    return true;
  } catch {
    return false; // every tier refused — the caller reports it; the app keeps running
  }
}

// --- debounced saving -------------------------------------------------------

export interface Saver<T = MarkDoc> {
  /** Record the item to be written; resets the debounce window. */
  queue(item: T): void;
  /** Write any pending item NOW and wait for it. Safe to call when idle. */
  flush(): Promise<void>;
  /** True while a write is queued but not yet written. */
  pending(): boolean;
  /** Forget the queued item WITHOUT writing it. For the change of account: what the
   *  leaving account queued must not go out as the arriving one's (see `rescope`). */
  drop(): void;
  /** `drop`, handing the queued item back so the caller can re-queue a reworked one — the
   *  adoption fold, which must not let a write it did not see land over it. */
  take(): T | null;
}

/**
 * Coalesce writes on the edit path.
 *
 * Only the LAST queued document is kept — intermediate states of a stroke have no value
 * once a newer one exists, and writing them would be pure overhead. Writes are also
 * serialized: a flush that arrives while a write is in flight chains behind it instead
 * of racing it, so two writes can never land out of order and leave the older document
 * on disk.
 *
 * `write` is injected so this is testable in node against a fake, and so the store can
 * be pointed at a different tier later without touching the coalescing logic. The item
 * type is open so a caller can ride context along with the document (the store queues the
 * owner it was edited under) without this layer knowing.
 */
export function createSaver<T = MarkDoc>(
  /** Any return value is ignored — the saver chains on it but does not interpret it, so a
   *  write that reports success (`saveDoc`) and one that returns nothing both fit. */
  write: (item: T) => unknown,
  delayMs: number = SAVE_DEBOUNCE_MS,
): Saver<T> {
  let queued: T | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const drop = (): T | null => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const item = queued;
    queued = null;
    return item;
  };

  const writeNow = (): Promise<void> => {
    const item = drop();
    if (item === null) return chain;
    chain = chain
      .then(async () => {
        await write(item);
      })
      .catch(() => {});
    return chain;
  };

  return {
    queue(item) {
      queued = item;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void writeNow(), delayMs);
    },
    flush: () => writeNow(),
    pending: () => queued !== null,
    drop: () => void drop(),
    take: drop,
  };
}

// --- store ------------------------------------------------------------------

interface AnnotState {
  /** The score currently open, or null before the first `open`. */
  scoreId: string | null;
  history: History;
  /** True between `open` and the document arriving — the overlay must not let a mark be
   *  drawn onto a placeholder that is about to be replaced by the loaded document. */
  loading: boolean;
  /** Load a score's marks, flushing any pending write for the previous one first. */
  open: (scoreId: string) => Promise<void>;
  /**
   * Apply a pure mutation, commit it to history, and schedule a save. No-op mutations
   * (unknown id) fall out here without touching history or storage.
   *
   * `gesture` folds a run of mutations into ONE undo step (see `amend`): pass the same
   * token for every sample of one continuous gesture and a fresh one — any unique string —
   * when the next begins. Omit it and the mutation is its own step, which also ENDS any
   * open gesture, so a caller that never passes one is unaffected and a caller whose
   * pointerup went missing cannot latch the history open.
   */
  apply: (fn: (doc: MarkDoc) => MarkDoc, gesture?: string) => void;
  /**
   * Fold a document from the ACCOUNT into the open one, saving it like an edit but adding
   * no undo step — see `absorb`. The account lane's merge hook; nothing on the drawing path
   * should call it.
   */
  absorb: (fn: (doc: MarkDoc) => MarkDoc) => void;
  undo: () => void;
  redo: () => void;
  /** Write pending changes now. Call on unmount and on backgrounding. */
  flush: () => Promise<void>;
  /**
   * Re-read the account's copy of the score that is ALREADY open.
   *
   * `open` pulls once and then returns early when asked for the score it is already showing, so
   * without this a reader that stays open never hears from the account again — marks drawn on
   * another device appear only after the piece is closed and re-opened. Called on every
   * foreground, which is the moment the other device's work is sitting there waiting.
   *
   * A no-op when nothing is open, and merged rather than assigned (see markSync), so it can
   * never cost the player a stroke.
   */
  refresh: () => Promise<void>;
  /**
   * The account changed underneath the store — a sign-in, a sign-out, a renamed username.
   *
   * Files the leaving owner's pending write under THEIR scope, forgets their pending upload,
   * and re-opens the current score under the new owner: a reader left open on the stand goes
   * from one student's marks to the next's without being closed, and nothing the first
   * student drew can ride into the second's account. Driven by the ScopedStore registered
   * below; nothing else should need to call it.
   */
  rescope: () => void;
  /**
   * The signed-in account changed NAME (a school pilot re-keys accounts to real names).
   *
   * The same person and the same document, so nothing is re-read — but `openOwner` is captured
   * at `open` and is what every debounced write is filed under, so without this the store keeps
   * writing to the key `adoptMarks` has just emptied. Every stroke of that session then lands
   * somewhere no read ever looks again (`open` resolves the owner freshly), and the next launch
   * shows the pre-rename document with no sign that anything was lost. Driven by the ScopedStore
   * hook below, which runs BEFORE accountScope switches the owner — hence the explicit names.
   */
  renameOwner: (from: string, to: string) => void;
  /**
   * The player claimed the signed-out pile as theirs: move it under `owner`, fold it with
   * whatever the store was about to write, and re-open. The store's half of the accountScope
   * `absorbAnon` hook below; nothing else should need to call it.
   */
  adoptAnon: (owner: string | null) => void;
  /**
   * True once a save has failed outright — no storage tier accepted the document.
   *
   * Sticky for the session on purpose: the condition that caused it (a full disk, a full
   * localStorage quota) does not clear itself, and every later edit is unsaved too. Clearing
   * it on the next apparently-successful write would flicker a warning the user needs to keep
   * seeing. A surface that shows marks MUST show this — losing a lesson's corrections without
   * being told is the one failure this feature cannot have.
   */
  saveFailed: boolean;
}

/**
 * The store is deliberately thin: it owns "which score is open" and wires the pure
 * functions above to storage. Anything worth testing is in those functions, not here.
 */
export const useAnnot = create<AnnotState>((set, get) => {
  /**
   * Whose document is open — captured at `open` and queued WITH every write, so a save
   * that lands after the account changed still goes to the owner who made the edit (see
   * `storageFor`). Module-level like `openGesture`: nothing renders on it.
   */
  let openOwner: string | null = null;

  const saver = createSaver<{ doc: MarkDoc; owner: string | null }>(async ({ doc, owner }) => {
    const ok = await saveDoc(doc, storageFor(owner));
    if (!ok) set({ saveFailed: true });
  });

  /**
   * The account lane. Local storage and the account are written from the same places but
   * on different clocks — see markSync.ts. `saveFailed` is deliberately NOT raised by an
   * upload failure: the warning it drives means "your markings are not saved", and they
   * are, on this device; a server that cannot be reached is not data loss.
   */
  const sync = createMarkSync({
    merge: (fn) => get().absorb(fn),
    current: () => get().history.present,
    // Nothing is open while the document is still being read: the store holds a placeholder
    // then, and a merge landing on it would be saved as the score's document and then thrown
    // away when the read completes — or, on the conflict path, pushed to the account AS the
    // score. Answering null makes every late response drop, the way it does for a score the
    // reader has moved on from; `open` pulls again once the document is in.
    openScoreId: () => (get().loading ? null : get().scoreId),
    owner: () => accountScope.owner(),
    delayMs: PUSH_DEBOUNCE_MS,
  });

  /** Persist a document to both tiers — disk now-ish, account later. */
  const record = (doc: MarkDoc): void => {
    saver.queue({ doc, owner: openOwner });
    sync.queue(doc);
  };

  /**
   * The gesture token whose step is currently on top of the undo stack, if any.
   *
   * A module-level `let`, not store state: nothing renders on it, and putting it in the
   * store would re-render every subscriber of `useAnnot` on each sample of a drag — the
   * exact cost the imperative live-stroke painting exists to avoid.
   */
  let openGesture: string | null = null;

  /** Adopt a new history, saving only if it actually moved (undo at the end of the
   *  stack returns the same object, and must not schedule a pointless write). Ends any
   *  open gesture: an undo mid-drag has rewound past the step a later sample would amend. */
  const track = (h: History): void => {
    openGesture = null;
    if (h === get().history) return;
    set({ history: h });
    record(h.present);
  };

  /**
   * Open `scoreId` as `owner`'s document.
   *
   * THE PLACEHOLDER GOES IN BEFORE THE FLUSHES, not after. The flush of the score being left
   * waits on its upload — a network round trip with no deadline, seconds on school wifi —
   * and for as long as it took, the store used to keep reporting the PREVIOUS score as open
   * and not loading. A reader that had already switched pieces drew the old marks over the
   * new pages, and a stroke made in that window was committed to the old document, saved
   * under its key and pushed as its own: a fingering written on piece B turned up on the
   * same page of piece A on every device, and was never on B at all. Now the switch is
   * visible the moment it is asked for, and the readers' `loading` gate holds until the
   * document is in. The queued writes carry their own document and owner, so flushing
   * them after the switch changes nothing about where they land.
   */
  const openAs = async (scoreId: string, owner: string | null): Promise<void> => {
    openGesture = null; // a new document shares no gesture with the one being left
    openOwner = owner;
    set({ scoreId, loading: true, history: emptyHistory(emptyDoc(scoreId)) });
    await saver.flush();
    await sync.flush(); // the score being left must reach the account before the next
    // A second `open` — or a change of account — may have won while this waited; the
    // one that did is loading its own document, so leave the store to it.
    if (get().scoreId !== scoreId || openOwner !== owner) return;
    const doc = await loadDoc(scoreId, storageFor(owner));
    if (get().scoreId !== scoreId || openOwner !== owner) return;
    set({ history: emptyHistory(doc), loading: false });
    // Deliberately NOT awaited: the reader opens on the device's copy immediately and
    // the account's half folds in when it arrives. Blocking the open on a network round
    // trip would make every score wait on the slowest connection, and offline it would
    // wait for the timeout — for a feature whose whole promise is local-first.
    void sync.pull(scoreId);
  };

  return {
    scoreId: null,
    history: emptyHistory(emptyDoc("")),
    loading: false,
    saveFailed: false,

    open: async (scoreId) => {
      if (get().scoreId === scoreId) return;
      await openAs(scoreId, accountScope.owner());
    },

    apply: (fn, gesture) => {
      // The placeholder is not the document (see `openAs`): a mutation landing on it would
      // be saved as the score's marks and then replaced by the real read. The readers gate on
      // `loading` and never get here; a surface that forgot to loses the stroke rather than
      // filing it under a document it was not drawn on.
      if (get().loading) return;
      const h = get().history;
      const doc = fn(h.present);
      if (doc === h.present) return;
      // The FIRST sample of a gesture commits a step like any other edit; the rest amend
      // it. So an interrupted gesture still leaves exactly one undoable step, and a
      // gesture whose end was never signalled ends by itself at the next unrelated edit.
      const nextH = gesture !== undefined && gesture === openGesture ? amend(h, doc) : commit(h, doc);
      openGesture = gesture ?? null;
      set({ history: nextH });
      record(nextH.present);
    },

    absorb: (fn) => {
      if (get().loading) return; // see `apply`; the lane's own guard drops these first
      const h = get().history;
      const nextH = absorb(h, fn);
      if (nextH === h) return;
      // The present changed under any gesture in progress; its next sample would amend the
      // step on the stack with a document that now carries the account's marks, which is
      // right, but the step's snapshot has been folded too, so the pair stay consistent.
      set({ history: nextH });
      record(nextH.present);
    },

    undo: () => track(undo(get().history)),
    redo: () => track(redo(get().history)),
    flush: async () => {
      await saver.flush();
      await sync.flush();
    },

    refresh: async () => {
      const { scoreId, loading } = get();
      // `openAs` pulls once the document is in; a pull now would land on the placeholder.
      if (!scoreId || loading) return;
      await sync.pull(scoreId);
    },

    renameOwner: (from, to) => {
      // The lane keys what the account last showed it by owner name; the entries have to
      // follow the person or the first push after a rename goes out unguarded.
      sync.rename(from, to);
      if (openOwner !== from) return;
      const { scoreId, history, loading } = get();
      if (scoreId && loading) {
        // The document is still being read under the OLD name — from a key adoption has just
        // emptied, so what arrives is at best stale and at worst blank — and the in-flight open
        // would find its owner gone and leave `loading` up for good. Re-filing what is in memory
        // would write the empty placeholder over the document adoption just moved. Start over
        // under the new name instead: the first read returns early on the owner change, and
        // this one reads the moved key.
        void openAs(scoreId, to);
        return;
      }
      openOwner = to;
      // A write queued (or in flight) from before the rename carries the OLD owner with it and
      // lands on the key adoption has just emptied. Re-filing what is in memory under the new
      // name means the version that matters is written where the next open looks; a stale write
      // that beats us there can only leave an older copy behind, never take one away.
      if (scoreId) saver.queue({ doc: history.present, owner: to });
    },

    adoptAnon: (owner) => {
      // THE QUEUED WRITE MUST NOT LAND OVER THE FOLD. Signing in re-opened this score under the
      // account and pulled its copy; the merge that brought it queued a save of the merged
      // document with the account's own key as its target, and the debounce may still be
      // running when the player answers the claim. `adoptMarks` folds the signed-out pile
      // into that key synchronously — and the queued write, unaware of it, then rewrites the
      // key with the pre-fold document. The pile had already been moved, so the marks the
      // player had just called theirs were gone from both tiers. Taking the write first and
      // re-queueing it folded with what adoption filed means whichever lands last carries
      // everything; a write that was not ours goes back as it was.
      const held = saver.take();
      adoptMarks(null, owner);
      if (held !== null) {
        if (held.owner !== owner) saver.queue(held);
        else {
          const store = liveKeyStore();
          const raw = store?.getItem(markKeyFor(owner, held.doc.scoreId)) ?? null;
          const doc = raw === null ? held.doc : mergeDocs(held.doc, parseDoc(held.doc.scoreId, raw));
          saver.queue({ doc, owner });
        }
      }
      get().rescope();
    },

    rescope: () => {
      const { scoreId } = get();
      // The leaving owner's write lands in THEIR scope — the owner rode along with the
      // document — but their upload is forgotten: the token, and the account it names,
      // are the next person's now.
      void saver.flush();
      sync.drop();
      openGesture = null;
      openOwner = accountScope.owner();
      set({ scoreId: null, history: emptyHistory(emptyDoc("")), loading: false });
      if (scoreId) void get().open(scoreId);
    },
  };
});

/**
 * Follow the account, like every other personal store (state/accountScope.ts).
 *
 * The keys are a family — one per score — so they cannot sit in SCOPED_BASES, whose moves
 * and purges go by exact key; each hook does the equivalent over the family, in both tiers.
 * The scope has ALREADY switched to the account when absorbAnon/discardAnon run, and is
 * anonymous again by the time clearAccount runs, hence the explicit owners. Registered at
 * module load, and the module is in the boot graph (library/LibraryHome → bulkActions), so
 * the hooks are in place before anyone can sign in.
 */
accountScope.register({
  reload: () => useAnnot.getState().rescope(),
  /**
   * Adopt, then RE-OPEN. `reload` has already run by now (accountScope switches the
   * owner, reloads every store, and only then asks the claim question), so the store
   * is holding an EMPTY document for the open score: it looked under the account's key
   * before the anonymous marks were moved there. `adoptMarks` moves the localStorage
   * keys and the files, but nothing tells the live store to look again — so the reader
   * still shows a blank page, and the first stroke drawn on it writes that blank
   * document straight over the marks the user just said were theirs. (A pull that
   * merges server marks does the same with no stroke at all.)
   *
   * Re-scoping is the whole fix: it re-reads the document that adoption just put in
   * place. It is safe to run twice — `rescope` flushes the saver first, and the saver
   * only writes when an edit is actually queued, so this cannot push the empty
   * document it is here to replace. What it CAN have queued is the pull that the
   * re-open fired — see `adoptAnon` for why that write is folded before it lands.
   */
  absorbAnon: () => {
    useAnnot.getState().adoptAnon(accountScope.owner());
  },
  /**
   * Marks are part of the anonymous pile too, and they used to ride the claim UNNAMED.
   * A bucket holding nothing but annotations counted as "nothing worth asking about", so
   * it absorbed silently into whoever signed in next — one student's fingerings adopted
   * into another's account and uploaded there on the first edit — and when a prompt did
   * appear it talked only about minutes and takes, so "no, it isn't" erased markings the
   * question had never mentioned. Counting the documents makes it stop and say so.
   */
  anonClaim: () => {
    const store = liveKeyStore();
    const marked = store ? scoreIdsOf(store.keys(), null).length : 0;
    return marked ? { marked } : null;
  },
  discardAnon: () => {
    forgetPending(null); // disowned on purpose: nothing left to protect them from
    purgeMarks(null);
  },
  clearAccount: (username) => purgeMarks(username),
  /**
   * Move the documents, then tell the OPEN one where it now lives. Moving the storage alone
   * left the live store filing every later save under the old name — see `renameOwner`.
   */
  rename: (from, to) => {
    adoptMarks(from, to);
    useAnnot.getState().renameOwner(from, to);
  },
});

/**
 * First run after marks became account-scoped: a signed-in device adopts the bare legacy
 * keys into the signed-in account — that is whose marks they were, the same call
 * accountScope made for the other stores when they were scoped. A signed-out device keeps
 * them as its anonymous bucket, which the next sign-in absorbs (or the claim prompt drops).
 * Flagged so it happens once: from then on a bare key is anonymous data, not legacy data.
 */
const SCOPED_FLAG = "tentacle.markscope.v1";
{
  const store = liveKeyStore();
  if (store && store.getItem(SCOPED_FLAG) === null) {
    const owner = accountScope.owner();
    if (owner) adoptMarks(null, owner);
    try {
      store.setItem(SCOPED_FLAG, "1");
    } catch {
      /* quota — it will try again next launch */
    }
  }
}

/**
 * The two edges of leaving and coming back.
 *
 * OUT — flush on the paths where the app stops running without unmounting anything.
 * `visibilitychange` is what fires when iOS backgrounds the WKWebView, and `pagehide`
 * covers a web tab closing; both are registered because neither alone covers both hosts.
 *
 * IN — refresh, because the account is the only place the OTHER device's marks exist and this
 * is the one moment they are certain to be waiting. It is deliberately the same event: the
 * device that just wrote flushed on its way out, so by the time this one comes back the
 * account already holds it. Nothing else re-reads while a score stays open, which is what
 * made a reader left on the stand show yesterday's markings for as long as it was left there.
 *
 * Guarded on `document` so importing this module in node (tests) is inert.
 */
if (typeof document !== "undefined") {
  const flush = (): void => {
    void useAnnot.getState().flush();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
    else void useAnnot.getState().refresh();
  });
  window.addEventListener("pagehide", flush);
}
