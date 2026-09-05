/**
 * Where one owner's marks live on the device — the key and path arithmetic, kept pure so
 * a test can pin it without a DOM or a filesystem.
 *
 * Marks are keyed by `scoreId`, a content hash, so two people who import the same etude
 * share the id. Every other personal store on the device is namespaced by the account
 * (state/accountScope.ts) and this one was not: on a shared school iPad the pile of marks
 * drawn while signed out went, unasked, to whoever signed in next — and their first edit
 * uploaded the lot into that account. So an owner is part of the address:
 *
 *   localStorage  tentacle.marks.<scoreId>                 anonymous (the bare legacy key)
 *                 tentacle.marks.<scoreId>::u:<username>   an account (same suffix as the
 *                                                          rest of the scoped stores)
 *   filesystem    tentacle-marks/<scoreId>.json            anonymous (legacy path)
 *                 tentacle-marks/u/<username>/<scoreId>.json
 *
 * The anonymous forms are the ones every existing device already has, which is what
 * makes the change safe to ship: nothing has to be rewritten for a signed-out device,
 * and a signed-in one adopts its bare keys once (see markDoc.ts).
 */
import { scopeSuffix } from "../../state/accountScope.ts";

export const MARK_KEY_PREFIX = "tentacle.marks.";
export const MARK_FS_FOLDER = "tentacle-marks";
/** Sub-folder holding the per-account folders, so an account folder can never be
 *  mistaken for a legacy `<scoreId>.json` sitting beside it. */
const ACCOUNT_SUBFOLDER = "u";
/** …and its path. Listing it IS "every account holding marks on this device", which the
 *  sign-out sweep needs; a second spelling of "u" would strand those folders silently. */
export const MARK_ACCOUNTS_FOLDER = `${MARK_FS_FOLDER}/${ACCOUNT_SUBFOLDER}`;

const OWNER_SEP = "::u:";

/** Storage key for one owner's marks on a score. `null` is the signed-out device. */
export const markKeyFor = (owner: string | null, scoreId: string): string =>
  `${MARK_KEY_PREFIX}${scoreId}${owner ? scopeSuffix(owner) : ""}`;

/** Folder holding one account's mark files. Encoded like the key suffix so the two
 *  addresses of a document can never disagree about who it belongs to. */
export const ownerFolder = (owner: string): string =>
  `${MARK_FS_FOLDER}/${ACCOUNT_SUBFOLDER}/${encodeURIComponent(owner)}`;

/** File path for one owner's marks on a score. */
export const markFileFor = (owner: string | null, scoreId: string): string =>
  owner ? `${ownerFolder(owner)}/${scoreId}.json` : `${MARK_FS_FOLDER}/${scoreId}.json`;

/** Take a storage key apart. Null for anything that is not a marks key. */
export function parseMarkKey(key: string): { scoreId: string; owner: string | null } | null {
  if (!key.startsWith(MARK_KEY_PREFIX)) return null;
  const rest = key.slice(MARK_KEY_PREFIX.length);
  const sep = rest.indexOf(OWNER_SEP);
  if (sep < 0) return rest ? { scoreId: rest, owner: null } : null;
  const scoreId = rest.slice(0, sep);
  if (!scoreId) return null;
  try {
    return { scoreId, owner: decodeURIComponent(rest.slice(sep + OWNER_SEP.length)) };
  } catch {
    return null; // a suffix nothing of ours wrote
  }
}

/** The score ids `owner` holds marks for, among `allKeys` (a localStorage listing). */
export function scoreIdsOf(allKeys: readonly string[], owner: string | null): string[] {
  const out: string[] = [];
  for (const k of allKeys) {
    const parsed = parseMarkKey(k);
    if (parsed && parsed.owner === owner) out.push(parsed.scoreId);
  }
  return out;
}

/** The score id a file in a marks folder is for, or null for anything else in it. */
export function scoreIdOfFile(name: string): string | null {
  return name.endsWith(".json") && name.length > 5 ? name.slice(0, -5) : null;
}
