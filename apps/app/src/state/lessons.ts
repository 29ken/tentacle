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

const KEY = "tentacle.lessons.v1";
const MAX_LESSONS = 300; // bound the stored blob; plenty of history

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

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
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

function newId(): string {
  return `lesson_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Build a Lesson from a server result + a chosen title. `now` is injected for
 *  testability (no ambient Date). */
export function lessonFromResult(result: LessonResultOut, title: string, now: string): Lesson {
  const headline = result.summary.headline?.trim();
  return {
    id: newId(),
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
  add: (lesson: Lesson) => void;
  remove: (id: string) => void;
  rename: (id: string, title: string) => void;
  toggleHomework: (id: string, index: number) => void;
  get: (id: string) => Lesson | undefined;
}

export const useLessons = create<LessonsState>((set, get) => ({
  lessons: load(),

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

  get: (id) => get().lessons.find((l) => l.id === id),
}));

accountScope.register({
  reload: () => useLessons.setState({ lessons: load() }),
  // Lessons are only created while signed in, so there's nothing anonymous to
  // absorb on sign-in — just reload into the account's scope.
  absorbAnon: () => useLessons.setState({ lessons: load() }),
});
