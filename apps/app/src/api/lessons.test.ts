import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn() }));

import { getToken } from "../state/secureToken.ts";
import { MAX_UPLOAD_MB, processLesson, tooLargeToProcess } from "./lessons.ts";

const mockedGetToken = vi.mocked(getToken);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const RESULT = {
  transcript: { text: "Play sul G.", segments: [], languages: ["en"], provider: "gladia@v2" },
  summary: {
    corrected_transcript: "Play sul G.",
    headline: "Sul G work",
    topics: ["sul G"],
    teacher_feedback: [],
    practice_checklist: [],
    pieces: [],
    terms: ["sul G"],
  },
  duration_s: 12,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("processLesson", () => {
  it("no-ops signed out, without touching the network", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const out = await processLesson(new Blob(["x"]));
    expect(out).toEqual({ ok: false, error: "signed-out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("submits multipart, polls, reports real progress, and returns the result", async () => {
    vi.useFakeTimers();
    mockedGetToken.mockResolvedValue("tok-123");
    const responses = [
      { ok: true, status: 200, json: async () => ({ job_id: "j1", stage: "uploading", progress: 5 }) },
      { ok: true, status: 200, json: async () => ({ status: "running", stage: "transcribing", progress: 50 }) },
      { ok: true, status: 200, json: async () => ({ status: "done", stage: "done", progress: 100, result: RESULT }) },
    ];
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));
    vi.stubGlobal("fetch", fetchMock);

    const seen: number[] = [];
    const p = processLesson(new Blob(["audio"]), "lesson.m4a", (pr) => seen.push(pr.progress));
    await vi.advanceTimersByTimeAsync(5000); // two ~2s poll intervals
    const out = await p;

    expect(out).toEqual({ ok: true, result: RESULT });
    // Submit was multipart POST with auth; then GETs on the job.
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/lessons/process");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    expect(init.body).toBeInstanceOf(FormData);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/lessons/process/j1");
    expect(seen).toContain(50);
    expect(seen[seen.length - 1]).toBe(100);
  });

  it("handles an old synchronous server that returns the full result", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => RESULT }));
    const out = await processLesson(new Blob(["x"]));
    expect(out).toEqual({ ok: true, result: RESULT });
  });

  it("maps a 503 on submit to the 'unconfigured' error with detail", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status: 503, json: async () => ({ detail: "set GLADIA_API_KEY" }),
    }));
    const out = await processLesson(new Blob(["x"]));
    expect(out).toEqual({ ok: false, error: "unconfigured", detail: "set GLADIA_API_KEY" });
  });

  it("maps a job that errors 'unconfigured' to the unconfigured error", async () => {
    vi.useFakeTimers();
    mockedGetToken.mockResolvedValue("tok-123");
    const responses = [
      { ok: true, status: 200, json: async () => ({ job_id: "j2", stage: "uploading", progress: 5 }) },
      { ok: true, status: 200, json: async () => ({ status: "error", error_kind: "unconfigured", error: "set GEMINI_API_KEY" }) },
    ];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(responses.shift())));
    const p = processLesson(new Blob(["x"]));
    await vi.advanceTimersByTimeAsync(3000);
    const out = await p;
    expect(out).toEqual({ ok: false, error: "unconfigured", detail: "set GEMINI_API_KEY" });
  });

  it("stops polling when the token expires mid-job instead of spinning to the timeout", async () => {
    vi.useFakeTimers();
    mockedGetToken.mockResolvedValue("tok-123");
    const responses = [
      { ok: true, status: 200, json: async () => ({ job_id: "j3", stage: "uploading", progress: 5 }) },
      { ok: false, status: 401, json: async () => ({ detail: "token expired" }) },
    ];
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));
    vi.stubGlobal("fetch", fetchMock);

    const p = processLesson(new Blob(["x"]));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toEqual({ ok: false, error: "signed-out" });
    expect(fetchMock).toHaveBeenCalledTimes(2); // submit + the one refused poll
  });

  it("swallows a network failure on submit", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const out = await processLesson(new Blob(["x"]));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("failed");
  });

  it("sends declared lesson languages as a form field, omitting it when empty", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => RESULT });
    vi.stubGlobal("fetch", fetchMock);

    await processLesson(new Blob(["x"]), "lesson.m4a", undefined, ["en", "ko"]);
    const withLangs = fetchMock.mock.calls[0][1].body as FormData;
    expect(withLangs.get("languages")).toBe("en,ko");

    await processLesson(new Blob(["x"]), "lesson.m4a", undefined, []);
    const withoutLangs = fetchMock.mock.calls[1][1].body as FormData;
    expect(withoutLangs.get("languages")).toBeNull();
  });

  it("sends the app language as summary_lang so the summary reads in the user's language", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => RESULT });
    vi.stubGlobal("fetch", fetchMock);

    // A Korean-taught lesson (languages=["ko"]) but the user reads Spanish.
    await processLesson(new Blob(["x"]), "lesson.m4a", undefined, ["ko"], "es");
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("summary_lang")).toBe("es");
    expect(body.get("languages")).toBe("ko"); // transcription still follows the spoken language

    // Omitted when the caller passes no app language (older callers).
    await processLesson(new Blob(["x"]), "lesson.m4a", undefined, ["ko"]);
    const noLang = fetchMock.mock.calls[1][1].body as FormData;
    expect(noLang.get("summary_lang")).toBeNull();
  });

  describe("pre-flight size cap", () => {
    const MB = 1024 * 1024;
    // Only .size is read before the pre-flight verdict, so a stub stands in
    // for a real (hundreds-of-MB) file.
    const blobOfSize = (size: number) => ({ size }) as unknown as Blob;

    it("refuses an oversized file before any keychain or network work", async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const out = await processLesson(blobOfSize(320 * MB), "lesson.mp4");
      expect(out).toEqual({
        ok: false,
        error: "too-large",
        detail: `this file is 320 MB; the limit is ${MAX_UPLOAD_MB} MB`,
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockedGetToken).not.toHaveBeenCalled();
    });

    it("lets a file at the cap through to the auth check", async () => {
      mockedGetToken.mockResolvedValue(null);
      const out = await processLesson(blobOfSize(MAX_UPLOAD_MB * MB), "lesson.m4a");
      expect(out).toEqual({ ok: false, error: "signed-out" });
    });

    // LessonsView asks this BEFORE saving a recording as pending, so an
    // unprocessable file never takes the one pending slot.
    it("exposes the same verdict to the UI", () => {
      expect(tooLargeToProcess(blobOfSize(320 * MB))).toBe(true);
      expect(tooLargeToProcess(blobOfSize(MAX_UPLOAD_MB * MB))).toBe(false);
    });
  });
});
