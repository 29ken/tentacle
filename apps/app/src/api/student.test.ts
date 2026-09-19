import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn() }));

import { getToken } from "../state/secureToken.ts";
import { setAgeGateHandler } from "./community.ts";
import {
  deviceTimeZone,
  fetchPracticePlan,
  fetchSkillHistory,
  fetchStudentModel,
  localDayOf,
  recordAnalyzedTake,
  recordBowTake,
  recordStudioSession,
  setRecommendationStatus,
  setSkillFocusGoal,
} from "./student.ts";

const mockedGetToken = vi.mocked(getToken);

const REPORT = {
  overall_score: 80,
  pitch_score: 75,
  notes: [],
} as unknown as import("./client.ts").PerformanceReport;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("recordAnalyzedTake", () => {
  it("no-ops without a session token (signed-out practice stays local)", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await recordAnalyzedTake({ report: REPORT, source: "karaoke" })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the take with auth, source, piece, metadata and the full report", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ session: { id: "ses_x" }, updated_skills: [], recommendations: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const ok = await recordAnalyzedTake({
      report: REPORT,
      source: "scales",
      piece: { key: "scale:G major", title: "G major" },
      metadata: { bpm: 80, a4: 440 },
    });

    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/sessions");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    const body = JSON.parse(init.body);
    expect(body.source).toBe("scales");
    expect(body.piece.title).toBe("G major");
    expect(body.metadata.bpm).toBe(80);
    expect(body.analyses[0].kind).toBe("performance_report");
    expect(body.analyses[0].payload.overall_score).toBe(80);
    expect(body.started_at).toBeTruthy();
  });

  it("swallows server errors (older backends without /student are a no-op)", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await recordAnalyzedTake({ report: REPORT, source: "karaoke" })).toBe(false);
  });

  it("swallows network failures", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await recordAnalyzedTake({ report: REPORT, source: "practice" })).toBe(false);
  });
});

describe("recordBowTake", () => {
  it("no-ops without a token and on a scoreless take (never touches the network)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mockedGetToken.mockResolvedValue(null);
    expect(await recordBowTake({ bow: 84, soundingSeconds: 20 })).toBe(false);
    mockedGetToken.mockResolvedValue("tok-123");
    expect(await recordBowTake({ bow: 84, soundingSeconds: 0 })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts a bow_report with the representative score, weight and string", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const ok = await recordBowTake({
      bow: 84,
      soundingSeconds: 20,
      cleanliness: 0.9,
      string: "D",
      bpm: 60,
    });

    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/sessions");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    const body = JSON.parse(init.body);
    expect(body.source).toBe("practice");
    expect(body.metadata.exercise).toBe("bowcheck");
    expect(body.metadata.string).toBe("D");
    expect(body.analyses[0].kind).toBe("bow_report");
    expect(body.analyses[0].payload.bow).toBe(84);
    expect(body.analyses[0].payload.sounding_seconds).toBe(20);
    expect(body.analyses[0].payload.string).toBe("D");
  });

  it("swallows server errors and network failures", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await recordBowTake({ bow: 84, soundingSeconds: 20 })).toBe(false);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await recordBowTake({ bow: 84, soundingSeconds: 20 })).toBe(false);
  });
});

/**
 * The server normalises `started_at` to UTC and folds the streak on the day of
 * the stamp — which is the wrong day for most of the world (Monday 08:50 in
 * Seoul is Sunday in UTC) while Home counts the device's own days. Every
 * session post carries the local day of its stamp so the two agree.
 */
describe("the local day rides with every session post", () => {
  /** The device-clock day of an ISO stamp — what `state/studioTime.dayKey`
   *  produces, spelled out here so the test does not lean on the code under test. */
  const deviceDay = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const capture = () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    return () => JSON.parse(fetchMock.mock.calls[0][1].body);
  };

  it("localDayOf is the device day of the stamp, and nothing for a stamp that does not parse", () => {
    // 23:30Z: the day differs from UTC's anywhere east of Greenwich, so the
    // assertion is against the local reading, whatever clock the runner has.
    expect(localDayOf("2026-07-04T23:30:00.000Z")).toBe(deviceDay("2026-07-04T23:30:00.000Z"));
    expect(localDayOf("2026-07-04T23:30:00.000Z")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // A bad string would be a 422 on the server and a lost session; send nothing instead.
    expect(localDayOf("not a date")).toBeUndefined();
  });

  it("a studio session carries the day its START fell on, not the day it was posted", async () => {
    const body = capture();
    await recordStudioSession({ startedAt: "2026-07-04T23:30:00.000Z", durationMinutes: 30 });
    expect(body().local_day).toBe(deviceDay("2026-07-04T23:30:00.000Z"));
  });

  it("a graded take and a bow take stamp the day of the same instant as started_at", async () => {
    let body = capture();
    await recordAnalyzedTake({ report: REPORT, source: "karaoke" });
    expect(body().local_day).toBe(deviceDay(body().started_at));

    body = capture();
    await recordBowTake({ bow: 84, soundingSeconds: 20 });
    expect(body().local_day).toBe(deviceDay(body().started_at));
  });
});

/**
 * The day alone cannot say which clock it was a day on, so the zone rides
 * beside it. Pinned to a clock AND a zone, so the assertions are literal: at
 * 23:30Z on the 4th, Tokyo is already the 5th and Los Angeles is still the 4th,
 * and each post names the zone that made it so. Node re-reads TZ on assignment,
 * for `Date`'s local getters and `Intl` alike — the same two the code uses.
 */
describe("the zone rides beside the day", () => {
  const STAMP = "2026-07-04T23:30:00.000Z";
  const savedTZ = process.env.TZ;

  const inZone = (zone: string) => {
    process.env.TZ = zone;
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    return () => JSON.parse(fetchMock.mock.calls[0][1].body);
  };

  afterEach(() => {
    vi.useRealTimers();
    if (savedTZ === undefined) delete process.env.TZ;
    else process.env.TZ = savedTZ;
  });

  it("deviceTimeZone is the zone the device reads its days in", () => {
    process.env.TZ = "Asia/Tokyo";
    expect(deviceTimeZone()).toBe("Asia/Tokyo");
    process.env.TZ = "America/Los_Angeles";
    expect(deviceTimeZone()).toBe("America/Los_Angeles");
  });

  it("a studio session posted from Tokyo names the 5th, in Asia/Tokyo", async () => {
    const body = inZone("Asia/Tokyo");
    await recordStudioSession({ startedAt: STAMP, durationMinutes: 30 });
    expect(body().started_at).toBe(STAMP);
    expect(body().local_day).toBe("2026-07-05");
    expect(body().tz).toBe("Asia/Tokyo");
  });

  it("the same instant posted from Los Angeles names the 4th, in America/Los_Angeles", async () => {
    const body = inZone("America/Los_Angeles");
    await recordStudioSession({ startedAt: STAMP, durationMinutes: 30 });
    expect(body().local_day).toBe("2026-07-04");
    expect(body().tz).toBe("America/Los_Angeles");
  });

  it("a graded take and a bow take stamp now, and name the zone now is read in", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(STAMP));
    let body = inZone("Asia/Tokyo");
    await recordAnalyzedTake({ report: REPORT, source: "karaoke" });
    expect(body().started_at).toBe(STAMP);
    expect(body().local_day).toBe("2026-07-05");
    expect(body().tz).toBe("Asia/Tokyo");

    body = inZone("America/Los_Angeles");
    await recordBowTake({ bow: 84, soundingSeconds: 20 });
    expect(body().started_at).toBe(STAMP);
    expect(body().local_day).toBe("2026-07-04");
    expect(body().tz).toBe("America/Los_Angeles");
  });

  it("sends no zone rather than a guess when the runtime cannot name one", async () => {
    const body = inZone("Asia/Tokyo");
    const realIntl = globalThis.Intl;
    vi.stubGlobal("Intl", {
      ...realIntl,
      DateTimeFormat: () => ({ resolvedOptions: () => ({}) }),
    });
    expect(deviceTimeZone()).toBeUndefined();
    await recordStudioSession({ startedAt: STAMP, durationMinutes: 30 });
    expect("tz" in body()).toBe(false);
    // ...and the day still goes, so the streak counts even unexplained.
    expect(body().local_day).toBe("2026-07-05");
  });
});

describe("recordStudioSession", () => {
  it("posts a duration-only studio session with tools metadata", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ session: { id: "ses_x" }, updated_skills: [], recommendations: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const ok = await recordStudioSession({
      startedAt: "2026-07-04T10:00:00.000Z",
      durationMinutes: 42.5,
      tools: ["tuner", "metronome"],
    });

    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/sessions");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    const body = JSON.parse(init.body);
    expect(body.source).toBe("studio");
    expect(body.started_at).toBe("2026-07-04T10:00:00.000Z");
    expect(body.ended_at).toBeTruthy();
    expect(body.duration_minutes).toBe(42.5);
    expect(body.metadata.tools).toEqual(["tuner", "metronome"]);
    expect(body.analyses).toBeUndefined();
  });

  it("attaches the passive observation as a studio_observation analysis", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    await recordStudioSession({
      startedAt: "2026-07-04T10:00:00.000Z",
      durationMinutes: 30,
      observation: { intonation: { n: 5000, mean_abs_cents: 11.5 } },
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.analyses).toHaveLength(1);
    expect(body.analyses[0].kind).toBe("studio_observation");
    expect(body.analyses[0].payload.intonation.mean_abs_cents).toBe(11.5);
  });

  it("forwards the session timeline, capped to the most recent 500 events", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const timeline = Array.from({ length: 600 }, (_, i) => ({
      at_ms: i * 1000,
      active_ms: i * 900,
      kind: "tool" as const,
      detail: `tool-${i}`,
    }));
    await recordStudioSession({
      startedAt: "2026-07-04T10:00:00.000Z",
      durationMinutes: 30,
      timeline,
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.metadata.timeline).toHaveLength(500);
    expect(body.metadata.timeline[499].detail).toBe("tool-599"); // newest kept
  });

  it("clamps runaway durations to the server's 24h ceiling", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    await recordStudioSession({ startedAt: "2026-07-04T10:00:00.000Z", durationMinutes: 9999 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).duration_minutes).toBe(1440);
  });

  it("no-ops on zero duration and when signed out", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mockedGetToken.mockResolvedValue("tok-123");
    expect(
      await recordStudioSession({ startedAt: "2026-07-04T10:00:00.000Z", durationMinutes: 0 }),
    ).toBe(false);
    mockedGetToken.mockResolvedValue(null);
    expect(
      await recordStudioSession({ startedAt: "2026-07-04T10:00:00.000Z", durationMinutes: 30 }),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("swallows server errors (older backends are a no-op)", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(
      await recordStudioSession({ startedAt: "2026-07-04T10:00:00.000Z", durationMinutes: 30 }),
    ).toBe(false);
  });
});

describe("setRecommendationStatus", () => {
  it("PATCHes the recommendation status with auth", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    expect(await setRecommendationStatus("rec_1", "done")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/recommendations/rec_1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body).status).toBe("done");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
  });

  it("returns false signed out and on error", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mockedGetToken.mockResolvedValue(null);
    expect(await setRecommendationStatus("rec_1", "done")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await setRecommendationStatus("rec_1", "done")).toBe(false);
  });
});

describe("setSkillFocusGoal", () => {
  it("POSTs a skill goal with the target skill", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    expect(await setSkillFocusGoal("shifting", "Shifting")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/goals");
    const body = JSON.parse(init.body);
    expect(body.kind).toBe("skill");
    expect(body.target.skill_id).toBe("shifting");
    expect(body.title).toContain("Shifting");
  });

  it("returns false signed out", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await setSkillFocusGoal("shifting", "Shifting")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchPracticePlan", () => {
  it("returns null when signed out, without touching the network", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchPracticePlan()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the plan with auth and a clamped minutes constraint", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const plan = {
      segments: [
        { activity: "warmup", title: "Tuner warm-up (experiment)", minutes: 3,
          why: "…", experiment: "tuner_warmup" },
        { activity: "repertoire", title: "Current piece", minutes: 17, why: "…", experiment: "" },
      ],
      total_minutes: 20,
    };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => plan });
    vi.stubGlobal("fetch", fetchMock);

    const out = await fetchPracticePlan(1000); // silly value -> clamped to server max
    expect(out?.segments[0].experiment).toBe("tuner_warmup");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/plan?minutes=240");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
  });

  it("returns null on server errors and offline", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await fetchPracticePlan()).toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await fetchPracticePlan()).toBeNull();
  });
});

describe("fetchSkillHistory", () => {
  it("fetches a skill's points with auth", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const points = [{ at: "2026-07-01T10:00:00.000Z", level: 62, confidence: 0.3 }];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ skill_id: "intonation", points }),
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchSkillHistory("intonation")).toEqual(points);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/skills/intonation/history");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
  });

  it("returns null signed out and on errors", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mockedGetToken.mockResolvedValue(null);
    expect(await fetchSkillHistory("intonation")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await fetchSkillHistory("intonation")).toBeNull();
  });
});

describe("fetchStudentModel", () => {
  it("returns null when signed out, without touching the network", async () => {
    mockedGetToken.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchStudentModel()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the model with auth when signed in", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const model = {
      user_id: 1,
      technical: { skills: { intonation: { skill_id: "intonation", level: 72 } } },
      stats: { sessions_count: 3 },
      recommendations: [],
    };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => model });
    vi.stubGlobal("fetch", fetchMock);
    const out = await fetchStudentModel();
    expect(out?.technical.skills.intonation.level).toBe(72);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/student/model");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
  });

  it("returns null on server errors and offline", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await fetchStudentModel()).toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await fetchStudentModel()).toBeNull();
  });
});

/**
 * The legacy age gate reaching the one endpoint it could not reach.
 *
 * An account created before the gate was mandatory sits on consent_status 'none',
 * and /student/sessions is behind the same server-side `_require_consent` as the
 * community writes: it 403s with X-Consent-Required. The interceptor that asks and
 * replays lives in api/community's request helper, and this path is a raw fetch —
 * so every graded take of such an account fell into `catch { return false }` with
 * no prompt, no retry and nothing on screen to explain the empty skills card.
 */
describe("student-model ingest and the age gate", () => {
  const gated = () =>
    ({
      ok: false,
      status: 403,
      headers: { get: (h: string) => (h === "X-Consent-Required" ? "age_unknown" : null) },
      json: async () => ({ detail: "tell us the year you were born to continue" }),
    }) as unknown as Response;

  const accepted = () =>
    ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ session: { id: "ses_x" }, updated_skills: [], recommendations: [] }),
    }) as unknown as Response;

  afterEach(() => setAgeGateHandler(null));

  it("asks for the birth year and re-sends the take once it is answered", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValueOnce(gated()).mockResolvedValueOnce(accepted());
    vi.stubGlobal("fetch", fetchMock);
    const asked = vi.fn().mockResolvedValue(true); // …and the answer was `granted`
    setAgeGateHandler(asked);

    expect(await recordAnalyzedTake({ report: REPORT, source: "karaoke" })).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up quietly when the prompt is dismissed — one ask, not a loop", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const fetchMock = vi.fn().mockResolvedValue(gated());
    vi.stubGlobal("fetch", fetchMock);
    setAgeGateHandler(vi.fn().mockResolvedValue(false));

    expect(await recordAnalyzedTake({ report: REPORT, source: "karaoke" })).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no replay on a dismissal
  });

  it("leaves an ordinary failure alone", async () => {
    mockedGetToken.mockResolvedValue("tok-123");
    const plain = { ok: false, status: 500, headers: { get: () => null } } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(plain));
    const asked = vi.fn().mockResolvedValue(true);
    setAgeGateHandler(asked);

    expect(await recordAnalyzedTake({ report: REPORT, source: "karaoke" })).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });
});
