/**
 * The owner-keyed hold for what hangs off a scan a sign-out keeps.
 *
 * A scan the account never took is set aside at sign-out (state/useImports `park`) and
 * its bytes are spared. Its page plan and its take list live under the scan's content
 * hash alone — `tentacle.pageplan.<id>`, `tentacle.recordings.<id>` — which is the right
 * key on a personal device (a re-import inherits them) and the wrong one on a shared
 * iPad: the hash is a hash of the FILE, so two students in one class who import the same
 * part share it. Sparing those keys in place would hand the first student's practice
 * takes and page order to the second the moment she imported the part, and keep her own
 * takes on it for the first to hear. The marks do not have this problem because they are
 * keyed by owner as well as by score (annot/markScope.ts); this module gives the plan and
 * the take list the same address for exactly as long as they are kept.
 *
 *   tentacle.recordings.<id>              the device's — whoever holds the scan now
 *   tentacle.recordings.<id>::u:<owner>   held for one account while its scan is parked
 *   tentacle.pageplan.<id>                (same pair)
 *
 * `hold` moves the device's keys under the parking account when the scan is parked, so
 * the next account on the device starts from an empty take list and the file's own page
 * order. `restore` moves them back when the account signs in and the rows rejoin the
 * list, so the reader, the panel and the organizer keep reading the one key they have
 * always read. Nothing else in the app knows a held key exists; the sign-out purge spares
 * one only while its owner still has the scan parked (purgeLibrary, keptScans), and the
 * audio prune reads its take ids from the held lists rather than the device's.
 *
 * The takes' audio (recordingAudio.ts, IndexedDB) is keyed by take id, reachable only
 * through a list, so moving the list is what moves the audio out of reach — the blobs
 * stay where they are and the purge prunes around the held ids.
 *
 * Everything here is over an injectable slice of Storage and pure per key, so the rule is
 * testable without a DOM. Each move writes the destination first and removes the source
 * only once that write landed: a write that fails (quota) leaves the key where it was,
 * and where it was is somewhere the purge sweeps — a lost arrangement, never a leaked one.
 */
import { scopeSuffix } from "../state/accountScope.ts";
import { parsePlan, planKey } from "./reader/pagePlan.ts";
import { parseRecordings, recordingsKey, serializeRecordings, type Recording } from "./recordings.ts";

/** The slice of Storage the moves need — `keys` for the family sweeps. */
export interface HoldStore {
  keys(): string[];
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage as a HoldStore, or null where there is none (a node test run, storage off). */
export function liveHoldStore(): HoldStore | null {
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
}

const OWNER_SEP = "::u:";

export const heldRecordingsKey = (owner: string, scanId: string): string =>
  recordingsKey(scanId) + scopeSuffix(owner);
export const heldPlanKey = (owner: string, scanId: string): string => planKey(scanId) + scopeSuffix(owner);

/**
 * Take a held key apart: which store, which scan, for whom. Null for the device's own
 * (bare) keys and for anything else — so the purge can tell a held copy, which is spared
 * for its owner, from the device's, which never is.
 */
export function parseHeldKey(key: string): { store: "takes" | "plan"; scanId: string; owner: string } | null {
  const prefixes: Array<["takes" | "plan", string]> = [
    ["takes", recordingsKey("")],
    ["plan", planKey("")],
  ];
  for (const [store, prefix] of prefixes) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const sep = rest.indexOf(OWNER_SEP);
    if (sep <= 0) return null;
    try {
      return { store, scanId: rest.slice(0, sep), owner: decodeURIComponent(rest.slice(sep + OWNER_SEP.length)) };
    } catch {
      return null; // a suffix nothing of ours wrote
    }
  }
  return null;
}

/**
 * Two take lists folded into one, by take id. A take id is unique per take, so the same
 * id on both sides IS the same take; the newer list's row wins for it, which is the one
 * with the later rename. Nothing is ever dropped — a hold that met an older hold under the
 * same name, or a restore that met takes recorded on the device meanwhile, keeps both.
 */
const foldTakes = (have: string | null, raw: string | null): string | null => {
  if (raw === null) return have;
  if (have === null) return raw;
  const seen = new Map<string, Recording>();
  for (const r of [...parseRecordings(raw), ...parseRecordings(have)]) if (!seen.has(r.id)) seen.set(r.id, r);
  return serializeRecordings([...seen.values()].sort((a, b) => b.createdAt - a.createdAt));
};

/**
 * Two plans folded into one: the later one, by its `at` stamp — the last-writer-wins merge
 * the plan was stamped for (reader/pagePlan.ts). A plan that will not parse loses to any
 * that will; two that will not both go, since neither is a document anyone asked for.
 */
const foldPlan = (have: string | null, raw: string | null): string | null => {
  const a = have === null ? null : parsePlan(have);
  const b = raw === null ? null : parsePlan(raw);
  if (!a) return b ? raw : null;
  if (!b) return have;
  return b.at >= a.at ? raw : have;
};

type Fold = (have: string | null, raw: string | null) => string | null;

/** Move one key onto another, folding what the destination already holds. Destination
 *  first, source last, so a failed write leaves the source in place (see the header). */
function moveKey(store: HoldStore, from: string, to: string, fold: Fold): void {
  const raw = store.getItem(from);
  if (raw === null) return;
  const merged = fold(store.getItem(to), raw);
  try {
    if (merged === null) store.removeItem(to);
    else store.setItem(to, merged);
  } catch {
    return;
  }
  store.removeItem(from);
}

/** Park time: the device's take list and plan for each of `ids` go under `owner`. */
export function holdScanState(store: HoldStore, owner: string, ids: Iterable<string>): void {
  for (const id of ids) {
    moveKey(store, recordingsKey(id), heldRecordingsKey(owner, id), foldTakes);
    moveKey(store, planKey(id), heldPlanKey(owner, id), foldPlan);
  }
}

/** Sign-in: what `owner` held for each of `ids` becomes the device's again. */
export function restoreScanState(store: HoldStore, owner: string, ids: Iterable<string>): void {
  for (const id of ids) {
    moveKey(store, heldRecordingsKey(owner, id), recordingsKey(id), foldTakes);
    moveKey(store, heldPlanKey(owner, id), planKey(id), foldPlan);
  }
}

/**
 * Every held key of `owner`'s that is not for a scan in `except` — the orphans left when
 * the parked rows went without the hold (a stranger's registration of the name being
 * settled, a sign-out with the library no longer held). Dropped, not restored: with no
 * row to list the scan under, nothing could ever read them, and the takes' audio is
 * pruned around whatever is still held on the next purge.
 */
export function dropHeldStateExcept(store: HoldStore, owner: string, except: ReadonlySet<string>): void {
  for (const key of store.keys()) {
    const held = parseHeldKey(key);
    if (held && held.owner === owner && !except.has(held.scanId)) store.removeItem(key);
  }
}

/** A username change: everything held under `from` is held under `to` (folded, never
 *  clobbered), the way the parked rows themselves are moved by accountScope.rename. */
export function moveHeldState(store: HoldStore, from: string, to: string): void {
  if (from === to) return;
  for (const key of store.keys()) {
    const held = parseHeldKey(key);
    if (!held || held.owner !== from) continue;
    if (held.store === "takes") moveKey(store, key, heldRecordingsKey(to, held.scanId), foldTakes);
    else moveKey(store, key, heldPlanKey(to, held.scanId), foldPlan);
  }
}
