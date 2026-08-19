import { beforeEach, describe, expect, it } from "vitest";
import { lessonFromResult, newLessonId, useLessons } from "./lessons.ts";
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
  useLessons.setState({ lessons: [], pending: null });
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
