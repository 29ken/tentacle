/**
 * Durable copy of the lessons list — the reason a term of lesson summaries
 * survives a swipe-out.
 *
 * The list lived in localStorage alone, and on iOS that is not durable:
 * WKWebView storage can be dropped when the app is force-quit, and a write can
 * fail silently once the quota is reached. Unlike the Studio's practice minutes
 * (state/studioMirror), a lesson summary has **no server copy to fall back on**
 * — lesson audio is never stored server-side and the transcript row is nulled
 * after 24h, by design. So an eviction is not "re-fetch when online", it is the
 * permanent loss of every summary the student has ever collected.
 *
 * Same tier choice as studioMirror, secureToken and offlineCache: real files on
 * device (@capacitor/filesystem, Directory.Data), which the WebView's storage
 * reaper does not touch.
 *
 * ACCOUNT-SCOPED like every other personal bucket (state/accountScope): the file
 * lives under a folder derived from the signed-in username, so a shared device
 * can never restore one student's lessons into another's list.
 *
 * NOT mirrored: the pending-recording marker. It points at a blob in IndexedDB,
 * which the same reaper drops at the same time — a marker whose audio is gone is
 * worse than no marker, since it promises a retry that cannot work.
 *
 * Quiet no-op off-device (web, tests): localStorage is the durable tier there.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { accountScope } from "./accountScope.ts";
import type { Lesson } from "./lessons.ts";

const FS_ROOT = "tentacle-lessons";
const native = Capacitor.isNativePlatform();

/** Deterministic, filesystem-safe name for the owner (djb2) — same trick as
 *  state/studioMirror and state/offlineCache, so writer and reader agree. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** The active account's mirror file. Anonymous gets its own. */
function filePath(owner: string | null): string {
  return `${FS_ROOT}/u${hash(owner ?? "")}.json`;
}

/** Shape-check one lesson off disk: a single malformed record must not poison
 *  the restore, and a truncated file has to read as "nothing to restore". */
function readLesson(value: unknown): Lesson | null {
  if (typeof value !== "object" || value === null) return null;
  const l = value as Partial<Lesson>;
  if (typeof l.id !== "string" || !l.id) return null;
  if (typeof l.createdAt !== "string") return null;
  if (typeof l.summary !== "object" || l.summary === null) return null;
  return {
    id: l.id,
    createdAt: l.createdAt,
    title: typeof l.title === "string" ? l.title : "Lesson",
    durationS: typeof l.durationS === "number" && Number.isFinite(l.durationS) ? l.durationS : 0,
    languages: Array.isArray(l.languages) ? l.languages.filter((x): x is string => typeof x === "string") : [],
    segments: Array.isArray(l.segments) ? l.segments : [],
    summary: l.summary,
    ...(Array.isArray(l.homeworkDone)
      ? { homeworkDone: l.homeworkDone.filter((n): n is number => typeof n === "number") }
      : {}),
  };
}

/**
 * The durable copy for the active scope, or null when there is nothing usable —
 * off-device, never written, or unreadable. Never throws: a mirror that cannot
 * be read must leave the device exactly as it was.
 */
export async function readLessonsMirror(): Promise<Lesson[] | null> {
  if (!native) return null;
  try {
    const r = await Filesystem.readFile({
      path: filePath(accountScope.owner()),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    if (typeof r.data !== "string") return null;
    const parsed = JSON.parse(r.data) as { lessons?: unknown };
    if (!Array.isArray(parsed?.lessons)) return null;
    const lessons = parsed.lessons
      .map(readLesson)
      .filter((l): l is Lesson => l !== null);
    return lessons.length > 0 ? lessons : null;
  } catch {
    return null; // not written yet / unreadable
  }
}

/**
 * Write the durable copy for the active scope. Fire-and-forget by design: saving
 * a lesson must never wait on the filesystem, and a failed write costs nothing
 * that the localStorage copy doesn't already cover *this* session.
 */
export function writeLessonsMirror(lessons: Lesson[]): void {
  if (!native) return;
  void Filesystem.writeFile({
    path: filePath(accountScope.owner()),
    data: JSON.stringify({ version: 1, lessons }),
    directory: Directory.Data,
    encoding: Encoding.UTF8,
    recursive: true,
  }).catch(() => {
    /* out of space / unwritable — localStorage still covers this session */
  });
}

/**
 * Follow a username change: move the account's mirror file to the new name.
 *
 * The file is named after the owner (`filePath`), so a rename otherwise strands it —
 * unreadable by the renamed account and invisible to the sign-out purge, which only
 * ever asks for the CURRENT name. What is left behind is a term of lesson summaries:
 * a child's lesson with their teacher, transcribed, with nothing able to reach it.
 *
 * Moving rather than dropping keeps them across the rename; when the move can't be
 * done the old copy is deleted instead, exactly as offlineCache.renamePersisted
 * decides it — losing a mirror is fine, leaving it behind is not.
 */
export function renameLessonsMirror(from: string, to: string): void {
  if (!native || !from || !to || from === to) return;
  void Filesystem.rename({
    from: filePath(from),
    to: filePath(to),
    directory: Directory.Data,
    toDirectory: Directory.Data,
  }).catch(() => clearLessonsMirror(from));
}

/** Drop an account's durable copy (sign-out, same as clearAccount does for the
 *  localStorage buckets — a signed-out account leaves nothing behind). */
export function clearLessonsMirror(owner: string | null): void {
  if (!native) return;
  void Filesystem.deleteFile({ path: filePath(owner), directory: Directory.Data }).catch(() => {
    /* never written — nothing to drop */
  });
}
