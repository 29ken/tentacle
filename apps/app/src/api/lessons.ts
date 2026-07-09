/**
 * Lessons API (/lessons/*) — client half of apps/server/app/lessons/.
 *
 * One call today: POST /lessons/process uploads a recorded lesson and gets back
 * a transcript (multilingual, code-switching) + an AI summary. Standalone — the
 * result is stored locally (see state/lessons.ts), not folded into the Student
 * Model yet. Never throws: returns a tagged result so the UI can show a precise
 * message (signed-out, server-not-configured, or a generic failure).
 */

import { apiBaseUrl } from "./client.ts";
import { getToken } from "../state/secureToken.ts";

export interface LessonSegment {
  start_s: number;
  end_s: number;
  text: string;
  language: string;
  speaker: string;
}

export interface LessonSummaryOut {
  corrected_transcript: string;
  headline: string;
  topics: string[];
  teacher_feedback: string[];
  practice_checklist: string[];
  pieces: string[];
  terms: string[];
  engine?: string;
}

export interface LessonResultOut {
  transcript: {
    text: string;
    segments: LessonSegment[];
    languages: string[];
    provider: string;
  };
  summary: LessonSummaryOut;
  duration_s: number;
}

export type LessonError = "signed-out" | "unconfigured" | "too-large" | "failed" | "timed-out";

/** Give up after this long — a real transcription takes a while, but a genuine
 *  hang (dropped connection, stuck job) must not spin forever. */
export const LESSON_TIMEOUT_MS = 8 * 60_000;

export type ProcessOutcome =
  | { ok: true; result: LessonResultOut }
  | { ok: false; error: LessonError; detail?: string };

async function detailOf(res: Response): Promise<string | undefined> {
  try {
    return ((await res.json()) as { detail?: string }).detail;
  } catch {
    return undefined;
  }
}

/** Upload a lesson recording and run the transcribe + summarize pipeline. */
export async function processLesson(audio: Blob, filename = "lesson.m4a"): Promise<ProcessOutcome> {
  const token = await getToken();
  if (!token) return { ok: false, error: "signed-out" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LESSON_TIMEOUT_MS);
  try {
    const form = new FormData();
    form.append("audio", audio, filename);
    // No Content-Type header — the browser sets the multipart boundary itself.
    const res = await fetch(`${apiBaseUrl()}/lessons/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: controller.signal,
    });
    if (res.ok) return { ok: true, result: (await res.json()) as LessonResultOut };
    if (res.status === 503) return { ok: false, error: "unconfigured", detail: await detailOf(res) };
    if (res.status === 413) return { ok: false, error: "too-large", detail: await detailOf(res) };
    return { ok: false, error: "failed", detail: (await detailOf(res)) ?? `HTTP ${res.status}` };
  } catch (e) {
    // AbortError = our timeout fired; anything else = network/offline.
    if (e instanceof DOMException && e.name === "AbortError") return { ok: false, error: "timed-out" };
    return { ok: false, error: "failed", detail: String(e) };
  } finally {
    clearTimeout(timer);
  }
}
