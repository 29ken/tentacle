import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn() }));

import { getToken } from "../state/secureToken.ts";
import { processLesson } from "./lessons.ts";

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

  it("swallows a network failure on submit", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const out = await processLesson(new Blob(["x"]));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("failed");
  });
});
