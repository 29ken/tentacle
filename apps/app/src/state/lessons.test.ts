import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lessonAudio.ts", () => ({ deleteLessonAudio: vi.fn().mockResolvedValue(undefined) }));

import { accountScope } from "./accountScope.ts";
import { deleteLessonAudio } from "./lessonAudio.ts";
import { lessonFromResult, newLessonId, pendingLessonRecordings, useLessons } from "./lessons.ts";
import type { LessonResultOut } from "../api/lessons.ts";

const RESULT: LessonResultOut = {
  transcript: {
    text: "Play sul G, then shift.",
    segments: [{ start_s: 0, end_s: 3, text: "Play sul G, then shift.", language: "en", speaker: "teacher" }],
    languages: ["en"],
    provider: "gladia@v2",
  },
  summary: {
    corrected_transcript: "Play sul G, then shift.",
    headline: "Shifting on the G string",
    topics: ["sul G", "shifting"],
    teacher_feedback: ["keep the thumb loose"],
    practice_checklist: ["slow shifts"],
    pieces: [],
    terms: ["sul G"],
  },
  duration_s: 3,
};

beforeEach(() => {
  useLessons.setState({ lessons: [], pending: null, processingAcceptedAt: null });
  try {
    localStorage.clear();
  } catch {
    /* no storage under this runner — the in-memory assertions still hold */
  }
});

describe("lessons store", () => {
  it("builds a lesson from a result, defaulting the title to the headline", () => {
    const l = lessonFromResult(RESULT, "", "2026-07-06T10:00:00.000Z");
    expect(l.title).toBe("Shifting on the G string");
    expect(l.languages).toEqual(["en"]);
    expect(l.summary.terms).toContain("sul G");
    expect(l.durationS).toBe(3);
    // An explicit title wins over the headline.
    expect(lessonFromResult(RESULT, "Tuesday lesson", "2026-07-06T10:00:00.000Z").title).toBe(
      "Tuesday lesson",
    );
  });

  it("adopts the id the recording was already saved under", () => {
    // The recorder writes the audio to IndexedDB under this key BEFORE
    // transcribing, so the finished lesson must take the same id — otherwise the
    // saved recording orphans and the detail view has nothing to play back.
    const id = newLessonId();
    const l = lessonFromResult(RESULT, "", "2026-07-06T10:00:00.000Z", id);
    expect(l.id).toBe(id);
    // Omitting it still mints a fresh id, so existing callers are unaffected.
    expect(lessonFromResult(RESULT, "", "2026-07-06T10:00:00.000Z").id).not.toBe(id);
  });

  it("tracks a pending recording and releases it once transcribed", () => {
    const id = newLessonId();
    useLessons.getState().setPending({
      id,
      ext: "m4a",
      mime: "audio/mp4",
      createdAt: "2026-07-06T10:00:00.000Z",
      sizeBytes: 1234,
    });
    expect(useLessons.getState().pending?.id).toBe(id);

    useLessons.getState().add(lessonFromResult(RESULT, "", "2026-07-06T10:00:00.000Z", id));
    useLessons.getState().setPending(null);
    expect(useLessons.getState().pending).toBeNull();
    // The lesson kept the recording's id, so its stored audio is still reachable.
    expect(useLessons.getState().get(id)).toBeDefined();
  });

  it("add prepends (newest first); rename and remove work", () => {
    const a = lessonFromResult(RESULT, "A", "2026-07-05T10:00:00.000Z");
    const b = lessonFromResult(RESULT, "B", "2026-07-06T10:00:00.000Z");
    useLessons.getState().add(a);
    useLessons.getState().add(b);
    expect(useLessons.getState().lessons.map((l) => l.title)).toEqual(["B", "A"]);

    useLessons.getState().rename(a.id, "A renamed");
    expect(useLessons.getState().get(a.id)?.title).toBe("A renamed");

    useLessons.getState().remove(b.id);
    expect(useLessons.getState().lessons.map((l) => l.title)).toEqual(["A renamed"]);
  });
});


/**
 * The acknowledgement that lesson audio leaves the device.
 *
 * A lesson records a second person and ships their voice to processors outside Tentacle, so
 * "has this account agreed" has to be a durable, per-account fact — not a flag that a re-render
 * resets, and emphatically not one the NEXT person on a shared device inherits.
 */
describe("processing acknowledgement", () => {
  it("starts unanswered, and is remembered once given", () => {
    expect(useLessons.getState().processingAcceptedAt).toBeNull();
    useLessons.getState().acceptProcessing();
    const at = useLessons.getState().processingAcceptedAt;
    expect(at).toBeTruthy();
    expect(new Date(at as string).getTime()).not.toBeNaN();
  });

  it("keeps the FIRST answer when accept is called again", () => {
    useLessons.getState().acceptProcessing();
    const first = useLessons.getState().processingAcceptedAt;
    useLessons.getState().acceptProcessing();
    expect(useLessons.getState().processingAcceptedAt).toBe(first);
  });

  it("survives an ordinary lesson write, in the persisted document", () => {
    // The flag shares the lessons document, so a save that rebuilt it without carrying the
    // acknowledgement across would silently re-ask on the next recording.
    //
    // This node runner has no localStorage, so the assertion that matters — that the flag is
    // in what was WRITTEN, not merely in memory — needs a stand-in. Without one the check
    // silently degrades to "the store still holds it", which a dropped save would pass.
    const store = new Map<string, string>();
    const stub = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    };
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { value: stub, configurable: true });
    try {
      useLessons.getState().acceptProcessing();
      const at = useLessons.getState().processingAcceptedAt;
      useLessons.getState().add(lessonFromResult(RESULT, "", "2026-07-06T10:00:00.000Z"));
      expect(useLessons.getState().processingAcceptedAt).toBe(at);

      const raw = store.get("tentacle.lessons.v1");
      expect(raw, "the lessons document was never written").toBeTruthy();
      const doc = JSON.parse(raw as string);
      expect(doc.lessons).toHaveLength(1);
      expect(doc.processingAcceptedAt).toBe(at);
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});

describe("signing out takes the recordings with it", () => {
  afterEach(() => accountScope.switchTo(null));

  it("deletes this account's lesson audio and its unfinished recording", () => {
    accountScope.switchTo("ada");
    const a = lessonFromResult(RESULT, "A", "2026-07-06T10:00:00.000Z");
    useLessons.getState().add(a);
    useLessons.getState().setPending({
      id: "pending-1",
      ext: "m4a",
      mime: "audio/mp4",
      createdAt: "2026-07-07T10:00:00.000Z",
      sizeBytes: 1024,
    });
    vi.mocked(deleteLessonAudio).mockClear();

    accountScope.switchTo(null); // sign-out

    // The blobs are keyed by bare lesson id in a device-global store, so this is
    // the only chance to name them: the list and the marker go in the same breath.
    expect(vi.mocked(deleteLessonAudio).mock.calls.map((c) => c[0]).sort()).toEqual(
      [a.id, "pending-1"].sort(),
    );
  });

  it("leaves the store alone when nobody was signed in", () => {
    useLessons.getState().add(lessonFromResult(RESULT, "A", "2026-07-06T10:00:00.000Z"));
    vi.mocked(deleteLessonAudio).mockClear();
    accountScope.switchTo("ada"); // anonymous -> account is not a purge
    expect(deleteLessonAudio).not.toHaveBeenCalled();
  });
});

describe("pendingLessonRecordings — what a sign-out would destroy", () => {
  // The sign-out confirm reads this number synchronously to decide whether to ask
  // at all, so it has to follow the marker exactly: a stale 1 nags a player with
  // nothing to lose, a stale 0 lets the one copy of a lesson go without a word.
  const PENDING = {
    id: "pending-1",
    ext: "m4a",
    mime: "audio/mp4",
    createdAt: "2026-07-07T10:00:00.000Z",
    sizeBytes: 1024,
  };

  it("is 0 with nothing captured", () => {
    expect(pendingLessonRecordings()).toBe(0);
  });

  it("counts a captured recording that has no transcript yet", () => {
    useLessons.getState().setPending(PENDING);
    expect(pendingLessonRecordings()).toBe(1);
  });

  it("goes by the marker, synchronously, whether or not the blob is still there", () => {
    // No audio was ever written under PENDING.id here (lessonAudio is mocked to a
    // delete and nothing else), and the count is still 1: it is read before a
    // confirm can open, so it cannot await IndexedDB, and a marker that has
    // outlived its blob errs toward asking — the harmless side. Clearing such a
    // marker is the job of whatever finds the blob missing, not of this count.
    useLessons.getState().setPending(PENDING);
    const n: number = pendingLessonRecordings();
    expect(n).toBe(1);
  });

  it("drops back to 0 once the recording is transcribed", () => {
    useLessons.getState().setPending(PENDING);
    // The recorder's success path: the Lesson adopts the id, then the marker is
    // released — the recording is no longer owed anything.
    useLessons.getState().add(lessonFromResult(RESULT, "", "2026-07-07T10:05:00.000Z", PENDING.id));
    useLessons.getState().setPending(null);
    expect(pendingLessonRecordings()).toBe(0);
  });

  it("drops back to 0 once the recording is discarded", () => {
    useLessons.getState().setPending(PENDING);
    useLessons.getState().setPending(null); // discardPending releases the marker
    expect(pendingLessonRecordings()).toBe(0);
  });
});
