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

function load(): Lesson[] {
  if (!canStore()) return [];
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return [];
  }
}

function save(lessons: Lesson[]): void {
  if (!canStore()) return;
  try {
    const payload: Persisted = { version: 1, lessons: lessons.slice(0, MAX_LESSONS) };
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
  add: (lesson: Lesson) => void;
  remove: (id: string) => void;
  rename: (id: string, title: string) => void;
  toggleHomework: (id: string, index: number) => void;
  setLangs: (langs: string[]) => void;
  /** Claim (or release) the "recording captured, transcript owed" marker. */
  setPending: (pending: PendingLesson | null) => void;
  get: (id: string) => Lesson | undefined;
}

export const useLessons = create<LessonsState>((set, get) => ({
  lessons: load(),
  langs: loadLangs(),
  pending: loadPending(),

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

accountScope.register({
  reload: () => useLessons.setState({ lessons: load(), langs: loadLangs(), pending: loadPending() }),
  // Lessons are only created while signed in, so the LIST has nothing anonymous
  // to absorb — but the language picker works signed out, so a selection made
  // before signing in carries over (unless the account already declared one).
  absorbAnon: (readAnon) => {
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
    useLessons.setState({ lessons: load(), langs, pending: loadPending() });
  },
});
