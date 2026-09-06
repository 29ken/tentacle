/**
 * Lessons API (/lessons/*) — client half of apps/server/app/lessons/.
 *
 * One call today: POST /lessons/process uploads a recorded lesson and gets back
 * a transcript (multilingual, code-switching) + an AI summary. Standalone — the
 * result is stored locally (see state/lessons.ts), not folded into the Student
 * Model yet. Never throws: returns a tagged result so the UI can show a precise
 * message (signed-out, server-not-configured, or a generic failure).
 */

import { apiBaseUrl, authToken } from "./client.ts";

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

export type LessonError = "signed-out" | "unconfigured" | "too-large" | "busy" | "failed" | "timed-out";

/** Give up after this long — a real transcription takes a while, but a genuine
 *  hang (dropped connection, stuck job) must not spin forever. */
export const LESSON_TIMEOUT_MS = 8 * 60_000;

/** Largest file the pipeline accepts, mirroring the server's default cap
 *  (TENTACLE_MAX_LESSON_MB = 80 — raise both together). Checked before the
 *  upload starts: an oversized body never yields the server's clean 413,
 *  because Cloudflare rejects bodies over 100 MB mid-stream and WebKit
 *  surfaces that abort as an opaque "TypeError: Load failed". */
export const MAX_UPLOAD_MB = 80;

/** Past the cap the upload can never succeed. Exported so the UI can refuse a
 *  recording BEFORE it takes the one pending slot — a saved-and-pending file that
 *  is too big offers a "Try again" that can never work, and blocks every later
 *  lesson behind it. */
export function tooLargeToProcess(audio: Blob): boolean {
  return audio.size > MAX_UPLOAD_MB * 1024 * 1024;
}

export type ProcessOutcome =
  | { ok: true; result: LessonResultOut }
  | { ok: false; error: LessonError; detail?: string };

/** Server-driven progress while a lesson job runs. */
export interface LessonProgress {
  stage: string; // "uploading" | "transcribing" | "summarizing" | "done"
  progress: number; // 0–100
}

/** How often to poll the job status. */
const POLL_INTERVAL_MS = 2_000;

/**
 * Whether the signed-in account may see the Lessons UI. Lessons is deferred
 * pre-revenue (paid transcription + summary APIs, no revenue yet): the server
 * turns it on globally (TENTACLE_LESSONS_ENABLED) or per internal/demo account
 * (an allowlist), and the paid /lessons/process endpoint enforces the same check.
 * Defaults to hidden on any error / old server / signed-out — never publicises
 * the feature.
 */
export async function fetchLessonsEnabled(): Promise<boolean> {
  const token = await authToken();
  if (!token) return false;
  try {
    const res = await fetch(`${apiBaseUrl()}/lessons/enabled`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { enabled?: boolean };
    return body.enabled === true;
  } catch {
    return false;
  }
}

async function detailOf(res: Response): Promise<string | undefined> {
  try {
    return ((await res.json()) as { detail?: string }).detail;
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Submit a lesson recording and drive it to completion. Uploads once (a quick
 * request that returns a job id), then polls the server for real stage +
 * percentage — reported via `onProgress` — until the transcript + summary are
 * ready. Short polls replace one multi-minute held-open connection, so a proxy
 * or a stall can't leave the UI spinning forever. Backward compatible: an older
 * server that returns the full result synchronously is handled directly.
 */
export async function processLesson(
  audio: Blob,
  filename = "lesson.m4a",
  onProgress?: (p: LessonProgress) => void,
  languages?: string[],
  summaryLang?: string,
): Promise<ProcessOutcome> {
  // Before the token check — the size verdict is the actionable one, and it
  // must not depend on a Keychain read.
  if (tooLargeToProcess(audio)) {
    const mb = Math.round(audio.size / (1024 * 1024));
    return { ok: false, error: "too-large", detail: `this file is ${mb} MB; the limit is ${MAX_UPLOAD_MB} MB` };
  }
  const token = await authToken();
  if (!token) return { ok: false, error: "signed-out" };
  const auth = { Authorization: `Bearer ${token}` };

  // 1) Submit.
  let submit: Response;
  try {
    const form = new FormData();
    form.append("audio", audio, filename);
    // The teacher's declared lesson language(s) — the server constrains the
    // transcriber to them (lessons/api.py). An older server ignores the field.
    if (languages && languages.length > 0) form.append("languages", languages.join(","));
    // The student's Tentacle app language — the summary is WRITTEN in it, so a
    // lesson taught in another language still reads back in the one they set.
    // Independent of `languages` (which only steers transcription); an older
    // server ignores the field.
    if (summaryLang) form.append("summary_lang", summaryLang);
    submit = await fetch(`${apiBaseUrl()}/lessons/process`, { method: "POST", headers: auth, body: form });
  } catch (e) {
    return { ok: false, error: "failed", detail: String(e) };
  }
  if (!submit.ok) {
    if (submit.status === 503) return { ok: false, error: "unconfigured", detail: await detailOf(submit) };
    if (submit.status === 413) return { ok: false, error: "too-large", detail: await detailOf(submit) };
    // 429 carries a precise server sentence (daily cap / monthly minutes / too
    // many lessons processing) — "check your connection" would be wrong advice.
    if (submit.status === 429) return { ok: false, error: "busy", detail: await detailOf(submit) };
    return { ok: false, error: "failed", detail: (await detailOf(submit)) ?? `HTTP ${submit.status}` };
  }

  const body = (await submit.json()) as Record<string, unknown>;
  // Old synchronous server: the POST already returned the full result.
  if (body && "transcript" in body && "summary" in body) {
    return { ok: true, result: body as unknown as LessonResultOut };
  }
  const jobId = body?.job_id as string | undefined;
  if (!jobId) return { ok: false, error: "failed", detail: "server did not return a job id" };
  onProgress?.({ stage: String(body.stage ?? "uploading"), progress: Number(body.progress ?? 0) });

  // 2) Poll until done / error / overall timeout.
  const deadline = Date.now() + LESSON_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    let status: Response;
    try {
      status = await fetch(`${apiBaseUrl()}/lessons/process/${encodeURIComponent(jobId)}`, { headers: auth });
    } catch {
      continue; // transient network blip — keep polling until the deadline
    }
    if (status.status === 404) return { ok: false, error: "failed", detail: "lesson job expired" };
    // A token that expired mid-job never comes back on the next poll: without this
    // the loop spends the whole 8 minutes issuing rejected requests and then reports
    // "timed-out", which sends the user to check their connection instead of signing
    // back in. Anything else (5xx, a proxy hiccup) is worth another try.
    if (status.status === 401 || status.status === 403) return { ok: false, error: "signed-out" };
    if (!status.ok) continue;

    const s = (await status.json()) as {
      status: string; stage?: string; progress?: number;
      result?: LessonResultOut; error?: string; error_kind?: string;
    };
    onProgress?.({ stage: String(s.stage ?? "transcribing"), progress: Number(s.progress ?? 0) });
    if (s.status === "done" && s.result) return { ok: true, result: s.result };
    if (s.status === "error") {
      const error: LessonError = s.error_kind === "unconfigured" ? "unconfigured" : "failed";
      return { ok: false, error, detail: s.error };
    }
  }
  return { ok: false, error: "timed-out" };
}
