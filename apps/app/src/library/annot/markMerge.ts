/**
 * Reconciling one score's marks between two devices.
 *
 * THE RULE IS UNION, NOT LAST-WRITE-WINS. A player annotates a concerto on the iPad in a
 * lesson and adds a fingering on the phone on the train; whichever document reached the
 * server second must not erase the other. Last-write-wins would throw away a lesson's
 * markings to save one fingering, and losing a lesson's corrections without being told is
 * the single failure this feature cannot have (the same reasoning that makes `saveFailed`
 * sticky in markDoc.ts). So the merge keeps everything both sides have, and `deleted`
 * tombstones carry the one piece of information a union cannot infer — that an absent
 * mark was absent ON PURPOSE.
 *
 * THE MERGE MUST BE DETERMINISTIC, and that is a correctness requirement rather than
 * tidiness. Both devices run this same function against the same pair of documents and
 * then push the result; if they could disagree about the outcome they would push
 * different documents forever, each seeing the other as newer. So every tie here breaks
 * on data (`at`, then `id`, then the serialized mark) and never on "mine" vs "theirs" —
 * `mergeDocs(a, b)` and `mergeDocs(b, a)` describe the same document.
 */
import type { Mark, MarkDoc, Tombstone } from "./types.ts";

/**
 * How long an erase is remembered. See `Tombstone`.
 *
 * 90 days is chosen against the failure it trades against: a device that has been offline
 * longer than the TTL can hand back a mark it never learned was erased. A second device
 * (an iPad left in a case between terms) can easily be dark for weeks, so a short TTL
 * would resurrect marks in normal use; a year of tombstones on a heavily-erased page is
 * pointless weight. 90 days clears the realistic gap without keeping the list forever.
 */
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** Tombstones as a Map id → time, newest kept when an id somehow appears twice. */
function tombMap(doc: MarkDoc): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of doc.deleted ?? []) {
    if (!t || typeof t.id !== "string" || !t.id) continue;
    const at = typeof t.at === "number" && Number.isFinite(t.at) ? t.at : 0;
    const prev = m.get(t.id);
    if (prev === undefined || at > prev) m.set(t.id, at);
  }
  return m;
}

/**
 * Stable order for the merged mark list.
 *
 * PAINT ORDER IS SEMANTIC HERE, not cosmetic: marks render in document order, so a later
 * mark draws on top, and tape specifically exists to cover what came before it (see
 * `TapeMark`). Interleaving two devices' marks therefore has to reproduce the order they
 * were actually drawn in, which is what `at` records. `id` breaks exact-tie `at` values so
 * both devices land on the same list rather than merely a similar one.
 */
function byDrawOrder(a: Mark, b: Mark): number {
  const at = (m: Mark): number =>
    typeof m.at === "number" && Number.isFinite(m.at) ? m.at : 0;
  return at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * When a version of a mark last CHANGED — its edit stamp if it has one, else the moment it
 * was drawn. Not `at` alone: an in-place edit deliberately leaves `at` where it is (paint
 * order is semantic, see `byDrawOrder`), so `at` cannot tell an edited copy from the
 * original it replaced.
 */
function changedAt(m: Mark): number {
  const at = typeof m.at === "number" && Number.isFinite(m.at) ? m.at : 0;
  const edited = typeof m.editedAt === "number" && Number.isFinite(m.editedAt) ? m.editedAt : 0;
  return Math.max(at, edited);
}

/**
 * Pick between two versions of the SAME mark id.
 *
 * Divergence here is rare — an id is minted once, so this only happens when both devices
 * edited the same mark (dragging a stamp, retyping a text mark, re-anchoring it in the
 * size-unlock migration). The one changed most recently wins; when that ties, the greater
 * serialization wins. The second rule looks arbitrary because it is: its only job is to be
 * the SAME arbitrary choice on both devices, which "prefer local" would not be.
 */
function pickMark(a: Mark, b: Mark): Mark {
  const aAt = changedAt(a);
  const bAt = changedAt(b);
  if (aAt !== bAt) return aAt > bAt ? a : b;
  if (a === b) return a;
  const aj = JSON.stringify(a);
  const bj = JSON.stringify(b);
  return aj >= bj ? a : b;
}

/** True when two mark lists are the same marks in the same order, by reference. */
function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a.length === b.length && a.every((m, i) => m === b[i]);
}

/** True when two tombstone lists carry the same (id, at) pairs in the same order. */
function sameTombs(a: readonly Tombstone[], b: readonly Tombstone[]): boolean {
  return a.length === b.length && a.every((t, i) => t.id === b[i].id && t.at === b[i].at);
}

/**
 * Union two versions of one score's marks.
 *
 * `local` is the document this device holds and `remote` the one it fetched, but the
 * result does not depend on which is which — see the determinism note above. The
 * `scoreId` comes from `local`: it is the document being opened, and a remote payload
 * disagreeing about its own key is not a reason to retarget the open document.
 *
 * Returns `local` ITSELF (same reference) when the merge changes nothing, which is the
 * no-op convention `commit` and the store's `apply` key off to skip a history entry and a
 * pointless write — so opening a score that is already in sync costs nothing.
 *
 * `now` is injected so the TTL prune is testable without freezing the clock.
 */
export function mergeDocs(local: MarkDoc, remote: MarkDoc, now: number = Date.now()): MarkDoc {
  const tombs = tombMap(local);
  for (const [id, at] of tombMap(remote)) {
    const prev = tombs.get(id);
    if (prev === undefined || at > prev) tombs.set(id, at);
  }
  // Drop expired tombstones BEFORE they filter marks, so an erase older than the TTL
  // stops suppressing its mark at the same moment it stops being remembered. Doing it
  // after would keep applying a tombstone this document is about to forget.
  for (const [id, at] of tombs) if (now - at > TOMBSTONE_TTL_MS) tombs.delete(id);

  const byId = new Map<string, Mark>();
  for (const m of [...local.marks, ...remote.marks]) {
    if (!m || typeof m.id !== "string" || !m.id) continue;
    if (tombs.has(m.id)) continue; // erased on one device — an erase is not "missing"
    const prev = byId.get(m.id);
    byId.set(m.id, prev === undefined ? m : pickMark(prev, m));
  }
  const marks = [...byId.values()].sort(byDrawOrder);

  const deleted = [...tombs]
    .map(([id, at]) => ({ id, at }))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const localTombs = local.deleted ?? [];
  if (sameMarks(marks, local.marks) && sameTombs(deleted, localTombs)) return local;

  // `rev` must clear BOTH inputs: it is what the two-tier read in markDoc.ts and the
  // server's write guard order documents by, and a merge that came out below the remote
  // it just absorbed would be rejected as stale on push.
  const rev = Math.max(local.rev, remote.rev) + 1;
  const merged: MarkDoc = { ...local, scoreId: local.scoreId, marks, rev };
  if (deleted.length) merged.deleted = deleted;
  else delete merged.deleted;
  return merged;
}

/**
 * Record an erase.
 *
 * Called by the remove helpers in markDoc.ts rather than by callers, so no erase path can
 * forget to leave a trace — a forgotten tombstone does not fail loudly, it just quietly
 * resurrects the mark on another device weeks later.
 */
export function addTombstones(doc: MarkDoc, ids: readonly string[], at: number): Tombstone[] {
  const tombs = tombMap(doc);
  for (const id of ids) if (id) tombs.set(id, at);
  return [...tombs]
    .map(([id, t]) => ({ id, at: t }))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Normalize whatever came off storage into well-formed tombstones, or undefined when
 *  there are none. Storage is untrusted the same way it is in `parseDoc`. */
export function parseTombstones(raw: unknown): Tombstone[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Tombstone[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const { id, at } = t as { id?: unknown; at?: unknown };
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, at: typeof at === "number" && Number.isFinite(at) ? at : 0 });
  }
  return out.length ? out : undefined;
}
