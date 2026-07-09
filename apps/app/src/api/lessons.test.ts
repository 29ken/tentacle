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

describe("processLesson", () => {
  it("no-ops signed out, without touching the network", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const out = await processLesson(new Blob(["x"]));
    expect(out).toEqual({ ok: false, error: "signed-out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uploads audio as multipart with auth and returns the result", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => RESULT });
    vi.stubGlobal("fetch", fetchMock);

    const out = await processLesson(new Blob(["audio"]), "lesson.m4a");
    expect(out).toEqual({ ok: true, result: RESULT });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/lessons/process");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("audio")).toBeInstanceOf(Blob);
  });

  it("maps a 503 to the 'unconfigured' error with detail", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status: 503, json: async () => ({ detail: "set GLADIA_API_KEY" }),
    }));
    const out = await processLesson(new Blob(["x"]));
    expect(out).toEqual({ ok: false, error: "unconfigured", detail: "set GLADIA_API_KEY" });
  });

  it("swallows network failures", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const out = await processLesson(new Blob(["x"]));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("failed");
  });

  it("maps an aborted (timed-out) request to the 'timed-out' error", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError")),
    );
    const out = await processLesson(new Blob(["x"]));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("timed-out");
  });
});
