/**
 * Durable copy of the Studio's practice buckets — the reason "practised today"
 * survives a swipe-out.
 *
 * The day buckets lived in localStorage alone, and on iOS that is not durable:
 * WKWebView storage can be dropped when the app is force-quit, and a write can
 * fail silently once the quota is reached. When that happens the studio reopens
 * with an empty day bucket, so the clock reads 0:00 and counts today from
 * scratch — the minutes are not gone (they were pushed to the account every
 * whole minute, which is why the leaderboard still has them) but the phone can
 * only get them back by asking the server, and only when it has a connection.
 *
 * The app already compensates for exactly this eviction elsewhere: the session
 * token and profile are mirrored into the Keychain (state/secureToken), and
 * cached class data into real files (state/offlineCache). Practice time — the
 * one number the Studio exists to report — had no such second copy. This is it,
 * written with the same tier choice as those two: real files on device
 * (@capacitor/filesystem, Directory.Data), which the WebView's storage reaper
 * does not touch.
 *
 * ACCOUNT-SCOPED like every other personal bucket (state/accountScope): the file
 * lives under a folder derived from the signed-in username, so a shared device
 * can never restore one player's practice time into another's studio. The
 * corollary is that the scope must be settled before a restore means anything —
 * useCommunityAuth.hydrate() re-points it when a Keychain-restored account
 * outlives its evicted localStorage profile, and the store re-reads this mirror
 * whenever the scope switches.
 *
 * Quiet no-op off-device (web, tests): localStorage is the durable tier there.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { accountScope } from "./accountScope.ts";
import { emptyTotals, type StudioTotals } from "./studioTime.ts";

const FS_ROOT = "tentacle-studio";
const native = Capacitor.isNativePlatform();

/** What the mirror holds — both halves of the stored blob, as the store keeps them. */
export interface StudioMirror {
  totals: StudioTotals;
  breakTotals: StudioTotals;
}

/** Deterministic, filesystem-safe name for the owner (djb2) — same trick as
 *  state/offlineCache and state/useDownloads, so writer and reader agree. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** The active account's mirror file. Anonymous gets its own. */
function filePath(owner: string | null): string {
  return `${FS_ROOT}/u${hash(owner ?? "")}.json`;
}

/** Shape-check a blob off disk: one malformed day must not poison the merge,
 *  and a truncated file has to read as "nothing to restore", not as zero. */
function readTotalsBlob(value: unknown): StudioTotals | null {
  if (typeof value !== "object" || value === null) return null;
  const { daily, lifetimeMs } = value as StudioTotals;
  if (typeof lifetimeMs !== "number" || !Number.isFinite(lifetimeMs)) return null;
  if (typeof daily !== "object" || daily === null) return null;
  const clean: Record<string, number> = {};
  for (const [day, ms] of Object.entries(daily)) {
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) clean[day] = ms;
  }
  return { daily: clean, lifetimeMs: Math.max(0, lifetimeMs) };
}

/**
 * The durable copy for the active scope, or null when there is nothing usable —
 * off-device, never written, or unreadable. Never throws: a mirror that cannot
 * be read must leave the device exactly as it was.
 */
export async function readStudioMirror(): Promise<StudioMirror | null> {
  if (!native) return null;
  try {
    const r = await Filesystem.readFile({
      path: filePath(accountScope.owner()),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    if (typeof r.data !== "string") return null;
    const parsed = JSON.parse(r.data) as Partial<StudioMirror>;
    const totals = readTotalsBlob(parsed?.totals);
    if (!totals) return null; // nothing trustworthy in there
    return { totals, breakTotals: readTotalsBlob(parsed?.breakTotals) ?? emptyTotals() };
  } catch {
    return null; // not written yet / unreadable
  }
}

/**
 * Write the durable copy for the active scope. Fire-and-forget by design: the
 * clock must never wait on the filesystem, and a failed write costs nothing that
 * the localStorage copy and the account mirror don't already cover.
 */
export function writeStudioMirror(mirror: StudioMirror): void {
  if (!native) return;
  void Filesystem.writeFile({
    path: filePath(accountScope.owner()),
    data: JSON.stringify(mirror),
    directory: Directory.Data,
    encoding: Encoding.UTF8,
    recursive: true,
  }).catch(() => {
    /* out of space / unwritable — the other copies still cover this session */
  });
}

/**
 * Follow a username change. The file is named after its owner, so without this the
 * account's durable copy is orphaned under the old name: the store keeps writing —
 * and the sign-out purge keeps deleting — the file for whichever name it last
 * reloaded under, which is no longer the live one. Same shape as
 * offlineCache.renamePersisted: if it cannot be moved it must not survive under the
 * old name either, so drop it instead.
 */
export async function renameStudioMirror(from: string, to: string): Promise<void> {
  if (!native || !from || !to || from === to) return;
  try {
    await Filesystem.rename({
      from: filePath(from),
      to: filePath(to),
      directory: Directory.Data,
      toDirectory: Directory.Data,
    });
  } catch {
    clearStudioMirror(from); // never written, or unmovable — it must not stay under the old name
  }
}

/** Drop an account's durable copy (sign-out, same as clearAccount does for the
 *  localStorage buckets — a signed-out account leaves nothing behind). */
export function clearStudioMirror(owner: string | null): void {
  if (!native) return;
  void Filesystem.deleteFile({ path: filePath(owner), directory: Directory.Data }).catch(() => {
    /* never written — nothing to drop */
  });
}
