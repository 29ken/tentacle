/**
 * Lessons store (Zustand) — the browsable list of processed lessons.
 *
 * Persisted to localStorage, account-scoped (same pattern as history/studio), so
 * the list survives reloads and follows the signed-in account. Stores the
 * transcript + summary (small text); the raw audio is NOT persisted here (it can
 * be large) — playback is best-effort within the session, and lesson audio never
 * lives in the model. Each lesson is shaped so a future TranscriptExtractor can
 * fold it into the Student Model untouched.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";
import { deleteLessonAudio } from "./lessonAudio.ts";
import {
  clearLessonsMirror,
  readLessonsMirror,
  renameLessonsMirror,
  writeLessonsMirror,
} from "./lessonsMirror.ts";
import type { LessonResultOut, LessonSegment, LessonSummaryOut } from "../api/lessons.ts";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.lessons.v1";
const LANGS_KEY = "tentacle.lessons.langs.v1";
/** Marker for a recording that was captured but never became a Lesson. */
const PENDING_KEY = "tentacle.lessons.pending.v1";
const MAX_LESSONS = 300; // bound the stored blob; plenty of history
/** A multilingual teacher's lesson realistically mixes 2–3 languages; the
 *  server enforces the same cap (MAX_LESSON_LANGS in lessons/api.py). */
export const MAX_LESSON_LANGS = 3;

export interface Lesson {
  id: string;
  createdAt: string; // ISO
  title: string;
  durationS: number;
  languages: string[];
  segments: LessonSegment[];
  summary: LessonSummaryOut;
  /** Indices of practice_checklist items ticked off as done. Optional so older
   *  persisted lessons load unchanged. */
  homeworkDone?: number[];
}

interface Persisted {
  version: 1;
  lessons: Lesson[];
  /**
   * When this account acknowledged where lesson audio actually goes (ISO), or absent
   * until they have.
   *
   * It lives in the lessons document rather than a key of its own so it inherits the
   * account scoping already built around it: one player's acknowledgement is not another's,
   * and signing out takes it with the rest of the bucket (see accountScope.SCOPED_BASES,
   * which lists this key). Absent is the SAFE reading — a device whose storage was cleared
   * asks again rather than assuming a consent nobody gave.
   */
  processingAcceptedAt?: string;
}

/**
 * A recording that is already saved in IndexedDB but has no transcript yet.
 *
 * Written BEFORE transcription is attempted. A lesson is unrepeatable — you can
 * re-record a practice take, but not Tuesday's lesson — so the audio has to
 * outlive every step that can fail: a dropped connection, a 429, an expired key,
 * or iOS killing the app mid-upload. Previously the recording was only saved
 * after a successful transcript, so any of those destroyed it while the UI said
 * "try again", with nothing left to try.
 *
 * `id` is both the IndexedDB key and the id the Lesson takes once it processes,
 * so a successful run re-keys nothing.
 */
export interface PendingLesson {
  id: string;
  ext: string;
  mime: string;
  createdAt: string; // ISO
  sizeBytes: number;
}

function parsePending(raw: string | null): PendingLesson | null {
  try {
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingLesson>;
    if (typeof p?.id !== "string" || !p.id) return null;
    return {
      id: p.id,
      ext: typeof p.ext === "string" && p.ext ? p.ext : "m4a",
      mime: typeof p.mime === "string" ? p.mime : "",
      createdAt: typeof p.createdAt === "string" ? p.createdAt : "",
      sizeBytes: typeof p.sizeBytes === "number" ? p.sizeBytes : 0,
    };
  } catch {
    return null;
  }
}

function loadPending(): PendingLesson | null {
  if (!canStore()) return null;
  try {
    return parsePending(localStorage.getItem(scopedKey(PENDING_KEY)));
  } catch {
    return null;
  }
}

function savePending(p: PendingLesson | null): void {
  if (!canStore()) return;
  try {
    if (p) localStorage.setItem(scopedKey(PENDING_KEY), JSON.stringify(p));
    else localStorage.removeItem(scopedKey(PENDING_KEY));
  } catch {
    /* over quota / disabled — best-effort marker; the audio blob still exists */
  }
}

function parse(raw: string | null): Lesson[] {
  try {
    if (!raw) return [];
    const p = JSON.parse(raw) as Partial<Persisted>;
    return Array.isArray(p?.lessons) ? (p.lessons as Lesson[]) : [];
  } catch {
    return [];
  }
}

/** The stored acknowledgement, or null when this account has never given one. */
function loadAccepted(): string | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(scopedKey(KEY));
    const p = raw ? (JSON.parse(raw) as Partial<Persisted>) : null;
    return typeof p?.processingAcceptedAt === "string" ? p.processingAcceptedAt : null;
  } catch {
    return null;
  }
}

function load(): Lesson[] {
  if (!canStore()) return [];
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return [];
  }
}

function save(lessons: Lesson[], acceptedAt: string | null = loadAccepted()): void {
  const capped = lessons.slice(0, MAX_LESSONS);
  // Durable first, and independently of localStorage: the whole point is that it
  // outlives storage the WebView is free to drop (see lessonsMirror), so it must
  // still be written on a device where localStorage is full or switched off.
  writeLessonsMirror(capped);
  if (!canStore()) return;
  try {
    const payload: Persisted = { version: 1, lessons: capped };
    // Never let an ordinary write drop the acknowledgement: it is in this same document,
    // so a save that forgot it would silently re-ask on the next recording.
    if (acceptedAt) payload.processingAcceptedAt = acceptedAt;
    localStorage.setItem(scopedKey(KEY), JSON.stringify(payload));
  } catch {
    /* over quota / disabled — keep in memory */
  }
}

function loadLangs(): string[] {
  if (!canStore()) return [];
  try {
    const p = JSON.parse(localStorage.getItem(scopedKey(LANGS_KEY)) ?? "[]") as unknown;
    return Array.isArray(p)
      ? p.filter((x): x is string => typeof x === "string").slice(0, MAX_LESSON_LANGS)
      : [];
  } catch {
    return [];
  }
}

function saveLangs(langs: string[]): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(LANGS_KEY), JSON.stringify(langs));
  } catch {
    /* over quota / disabled — keep in memory */
  }
}

function newId(): string {
  return `lesson_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Mint the id a recording is saved under before it has a transcript, so the
 *  same key carries through to the finished Lesson. */
export function newLessonId(): string {
  return newId();
}

/**
 * Fold the durable copy back in after a boot (and after a scope switch).
 *
 * Union by id, newest first: the mirror can only ever ADD lessons the device has
 * lost, never overwrite one it still holds — the live record is the fresher of
 * the two (a rename or a homework tick may not have reached the file yet).
 *
 * Deletions are safe because save() rewrites the mirror on every mutation,
 * remove() included, so a deleted lesson is gone from the file before the next
 * restore reads it. The one hazard is a delete whose mirror write failed; that
 * resurrects a single lesson, which the student can simply delete again — a far
 * better failure than losing the whole list.
 */
export async function hydrateLessonsFromMirror(): Promise<void> {
  // Whose mirror this read is FOR, captured before the await — the same guard
  // useStudioSession.hydrateFromMirror has, for the same race. readLessonsMirror
  // resolves the file from the scope at call time, and save() below writes
  // through scopedKey(KEY) and the mirror named after whoever owns the scope
  // THEN. A sign-out landing inside the bridge read (a term of transcripts is
  // several MB) would union the outgoing account's lessons into the anonymous
  // list, write them under the bare key and the anonymous mirror, and show them
  // signed out on a shared device until the next sign-in erased them.
  const owner = accountScope.owner();
  const mirrored = await readLessonsMirror();
  if (!mirrored || mirrored.length === 0) return;
  // The scope moved while the file was in flight: this read belongs to a scope
  // that is no longer the one we would write back to. reload() has already
  // started the incoming scope's own hydrate.
  if (accountScope.owner() !== owner) return;
  // Read state AFTER the await: a lesson may have landed while the file loaded.
  const cur = useLessons.getState().lessons;
  const have = new Set(cur.map((l) => l.id));
  const missing = mirrored.filter((l) => !have.has(l.id));
  if (missing.length === 0) return;
  const lessons = [...cur, ...missing]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, MAX_LESSONS);
  save(lessons);
  useLessons.setState({ lessons });
}

/** Build a Lesson from a server result + a chosen title. `now` is injected for
 *  testability (no ambient Date). `id` defaults to a fresh one, but the recorder
 *  passes the id its audio was already stored under so nothing is re-keyed. */
export function lessonFromResult(
  result: LessonResultOut,
  title: string,
  now: string,
  id: string = newId(),
): Lesson {
  const headline = result.summary.headline?.trim();
  return {
    id,
    createdAt: now,
    title: title.trim() || headline || "Lesson",
    durationS: result.duration_s,
    languages: result.transcript.languages,
    segments: result.transcript.segments,
    summary: result.summary,
  };
}

interface LessonsState {
  lessons: Lesson[]; // newest first
  /** The teacher's lesson language(s), ISO-639 codes, [] = auto-detect. Sent
   *  with each upload so transcription is constrained to them (up to 3). */
  langs: string[];
  /** A captured recording still waiting for a transcript, or null. */
  pending: PendingLesson | null;
  /**
   * When this account accepted that lesson audio leaves the device for processing
   * (ISO), or null if they never have — in which case nothing may be sent yet.
   *
   * A lesson records a SECOND PERSON, usually the teacher and often a minor, and the
   * audio reaches processors outside Tentacle. That is not something to infer from a
   * tap on "Record"; it is asked once, in the open, and remembered per account.
   */
  processingAcceptedAt: string | null;
  add: (lesson: Lesson) => void;
  remove: (id: string) => void;
  rename: (id: string, title: string) => void;
  toggleHomework: (id: string, index: number) => void;
  setLangs: (langs: string[]) => void;
  /** Claim (or release) the "recording captured, transcript owed" marker. */
  setPending: (pending: PendingLesson | null) => void;
  /** Record that the player has read where lesson audio goes and confirmed everyone
   *  in the room agreed to it. Idempotent: the first acceptance is the one kept. */
  acceptProcessing: () => void;
  get: (id: string) => Lesson | undefined;
}

export const useLessons = create<LessonsState>((set, get) => ({
  lessons: load(),
  langs: loadLangs(),
  pending: loadPending(),
  processingAcceptedAt: loadAccepted(),

  acceptProcessing: () =>
    set((s) => {
      if (s.processingAcceptedAt) return s;
      const at = new Date().toISOString();
      // Written through save() so it lands in the same document as the lessons, under
      // the same account scope — see Persisted.processingAcceptedAt.
      save(s.lessons, at);
      return { processingAcceptedAt: at };
    }),

  add: (lesson) =>
    set((s) => {
      const lessons = [lesson, ...s.lessons].slice(0, MAX_LESSONS);
      save(lessons);
      // NOTE: we deliberately do NOT prune the audio store here. The lesson LIST is
      // account-scoped but the IndexedDB audio store is keyed by bare lesson id, so
      // pruning to "ids in the current account's list" deleted every OTHER account's
      // recordings — sign in as B, record once, and all of A's audio was gone while A's
      // transcripts survived (silently un-playable forever). remove() already deletes a
      // lesson's own audio, and orphans are bounded by MAX_LESSONS.
      return { lessons };
    }),

  remove: (id) =>
    set((s) => {
      const lessons = s.lessons.filter((l) => l.id !== id);
      save(lessons);
      void deleteLessonAudio(id); // the recording goes with the lesson
      return { lessons };
    }),

  rename: (id, title) =>
    set((s) => {
      const lessons = s.lessons.map((l) => (l.id === id ? { ...l, title: title.trim() || l.title } : l));
      save(lessons);
      return { lessons };
    }),

  toggleHomework: (id, index) =>
    set((s) => {
      const lessons = s.lessons.map((l) => {
        if (l.id !== id) return l;
        const done = new Set(l.homeworkDone ?? []);
        if (done.has(index)) done.delete(index);
        else done.add(index);
        return { ...l, homeworkDone: [...done].sort((a, b) => a - b) };
      });
      save(lessons);
      return { lessons };
    }),

  setPending: (pending) => {
    savePending(pending);
    set({ pending });
  },

  setLangs: (langs) => {
    const clean = langs.slice(0, MAX_LESSON_LANGS);
    saveLangs(clean);
    set({ langs: clean });
  },

  get: (id) => get().lessons.find((l) => l.id === id),
}));

/**
 * How many recordings on this device were captured but never transcribed — the
 * ones signing out would destroy.
 *
 * Sign-out purges the scope's pending marker and the audio it names (see the
 * `reload` hook below), and that recording is the ONLY copy of the lesson: unlike
 * a practice take, Tuesday's lesson cannot be re-recorded, and it holds a second
 * person's voice. So the sign-out flow asks first, and this is the number it asks
 * about. Synchronous and pure on purpose — a confirm dialog decides whether to
 * open before any await, and a count read from the live marker cannot be stale
 * the way a bridge read can. Today the store has one pending slot (`pending`), so
 * this is 0 or 1; it is a count rather than a boolean so the caller's copy does
 * not have to change if the slot ever becomes a list.
 *
 * It counts the MARKER, not the audio. The marker is a localStorage row and the
 * bytes are an IndexedDB blob, two stores the WebView can drop separately —
 * an eviction under storage pressure, or site data cleared for one and not the
 * other — leaving a `pending` that names a recording nothing holds. LessonsView
 * already meets that case ("That recording is no longer on this device."), but
 * only when the player taps Finish; until then the marker stands. So a count
 * from the marker alone can be an overcount, never an undercount, and that is
 * the harmless direction: a confirm about a recording that is already gone costs
 * a needless tap, whereas checking the blob would put an await before the dialog
 * can open — the staleness this function exists to avoid. The fix belongs at the
 * source, not here: whatever finds the blob missing should clear the marker, so
 * the next count is right.
 */
export function pendingLessonRecordings(): number {
  return useLessons.getState().pending ? 1 : 0;
}

let mirrorOwner: string | null = accountScope.owner();

accountScope.register({
  reload: () => {
    const prev = mirrorOwner;
    mirrorOwner = accountScope.owner();
    // Walking away from an account (sign-out) drops its durable copy too, for the
    // same reason accountScope.clearAccount purges its localStorage buckets: a
    // recycled username on a shared device must inherit nothing.
    if (prev !== null && prev !== mirrorOwner) {
      clearLessonsMirror(prev);
      // …and the recordings, which nothing else can reach. The blobs live in a
      // DEVICE-GLOBAL IndexedDB keyed by bare lesson id (see lessonAudio), so the
      // localStorage purge cannot touch them — while the list and the pending
      // marker that NAME them are purged in the same breath. Up to 80 MB each of a
      // child's and their teacher's voices would then sit on a shared iPad for
      // ever: unlistable, unplayable, and unerasable by anything the app can do.
      // Read the ids from the OUTGOING state, which is still live here (the
      // setState below replaces it) — this is the last moment anything knows them.
      // Only this account's ids, never a sweep of the store: it is shared with
      // every other account on the device (see add()).
      const { lessons, pending } = useLessons.getState();
      for (const l of lessons) void deleteLessonAudio(l.id);
      if (pending) void deleteLessonAudio(pending.id);
    }
    // processingAcceptedAt is re-read with the rest: it belongs to the ACCOUNT, so the
    // next person on this device must be asked again rather than inheriting a consent
    // the previous one gave.
    useLessons.setState({
      lessons: load(),
      langs: loadLangs(),
      pending: loadPending(),
      processingAcceptedAt: loadAccepted(),
    });
    void hydrateLessonsFromMirror();
  },
  // Lessons are only created while signed in, so the LIST has nothing anonymous
  // to absorb — but the language picker works signed out, so a selection made
  // before signing in carries over (unless the account already declared one).
  absorbAnon: (readAnon) => {
    // The anonymous durable copy goes the way its localStorage twin does. Lessons
    // can't be made signed out, so there is nothing in it to carry over.
    clearLessonsMirror(null);
    let langs = loadLangs();
    if (langs.length === 0) {
      try {
        const anon = JSON.parse(readAnon(LANGS_KEY) ?? "[]") as unknown;
        if (Array.isArray(anon)) {
          langs = anon
            .filter((x): x is string => typeof x === "string")
            .slice(0, MAX_LESSON_LANGS);
          if (langs.length > 0) saveLangs(langs);
        }
      } catch {
        /* unreadable anon value — keep the account's (empty) selection */
      }
    }
    useLessons.setState({
      lessons: load(),
      langs,
      pending: loadPending(),
      processingAcceptedAt: loadAccepted(),
    });
    void hydrateLessonsFromMirror();
  },
  // The mirror file is named after the owner too, so a rename that only moved the
  // localStorage keys orphaned it under the old name — out of reach of the app, of
  // the sign-out purge and of account deletion, i.e. unerasable.
  rename: (from, to) => {
    renameLessonsMirror(from, to);
    if (mirrorOwner === from) mirrorOwner = to;
  },
});

// Repair an evicted list at boot. Nothing awaits this — the view paints from
// localStorage first and fills in the moment the file lands.
void hydrateLessonsFromMirror();
