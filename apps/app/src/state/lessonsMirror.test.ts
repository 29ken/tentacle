import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The mirror only does anything on a device, so the whole file is exercised
 * against a fake native filesystem — without it every assertion here would pass
 * vacuously against the documented web no-op.
 */
const { files } = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    readFile: ({ path }: { path: string }) =>
      files.has(path) ? Promise.resolve({ data: files.get(path) }) : Promise.reject(new Error("ENOENT")),
    writeFile: ({ path, data }: { path: string; data: string }) => {
      files.set(path, data);
      return Promise.resolve();
    },
    deleteFile: ({ path }: { path: string }) => {
      files.delete(path);
      return Promise.resolve();
    },
    rename: ({ from, to }: { from: string; to: string }) => {
      if (!files.has(from)) return Promise.reject(new Error("ENOENT"));
      files.set(to, files.get(from)!);
      files.delete(from);
      return Promise.resolve();
    },
  },
}));

import { accountScope } from "./accountScope.ts";
import {
  hydrateLessonsFromMirror,
  lessonFromResult,
  useLessons,
  type Lesson,
} from "./lessons.ts";
import { clearLessonsMirror, readLessonsMirror, writeLessonsMirror } from "./lessonsMirror.ts";
import type { LessonResultOut } from "../api/lessons.ts";

const RESULT: LessonResultOut = {
  transcript: {
    text: "Play sul G, then shift.",
    segments: [
      { start_s: 0, end_s: 3, text: "Play sul G, then shift.", language: "en", speaker: "teacher" },
    ],
    languages: ["en"],
    provider: "gladia@v2",
  },
  summary: {
    corrected_transcript: "Play sul G, then shift.",
    headline: "Shifting on the G string",
    topics: ["shifting"],
    teacher_feedback: ["keep the thumb loose"],
    practice_checklist: ["slow shifts"],
    pieces: [],
    terms: ["sul G"],
  },
  duration_s: 3,
};

const make = (title: string, when: string): Lesson => lessonFromResult(RESULT, title, when);

/** Let a fire-and-forget filesystem call land. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  files.clear();
  accountScope.switchTo(null);
  useLessons.setState({ lessons: [], pending: null });
});

describe("lessons durable mirror", () => {
  it("round-trips the list through the filesystem", async () => {
    const a = make("A", "2026-07-05T10:00:00.000Z");
    writeLessonsMirror([a]);
    const back = await readLessonsMirror();
    expect(back?.map((l) => l.title)).toEqual(["A"]);
    expect(back?.[0].summary.headline).toBe("Shifting on the G string");
  });

  it("restores lessons that localStorage lost, newest first", async () => {
    const older = make("older", "2026-07-05T10:00:00.000Z");
    const newer = make("newer", "2026-07-07T10:00:00.000Z");
    writeLessonsMirror([newer, older]);
    // Simulate an eviction: the device kept only the newest one.
    useLessons.setState({ lessons: [newer] });

    await hydrateLessonsFromMirror();
    expect(useLessons.getState().lessons.map((l) => l.title)).toEqual(["newer", "older"]);
  });

  it("never overwrites a lesson the device still holds", async () => {
    const l = make("original", "2026-07-05T10:00:00.000Z");
    writeLessonsMirror([l]);
    // The live copy was renamed after the mirror was written.
    useLessons.setState({ lessons: [{ ...l, title: "renamed" }] });

    await hydrateLessonsFromMirror();
    expect(useLessons.getState().lessons.map((l2) => l2.title)).toEqual(["renamed"]);
  });

  it("does not resurrect a deleted lesson, because remove rewrites the mirror", async () => {
    const a = make("A", "2026-07-05T10:00:00.000Z");
    const b = make("B", "2026-07-06T10:00:00.000Z");
    useLessons.getState().add(a);
    useLessons.getState().add(b);
    useLessons.getState().remove(a.id); // save() rewrites the mirror without A

    await hydrateLessonsFromMirror();
    expect(useLessons.getState().lessons.map((l) => l.title)).toEqual(["B"]);
  });

  it("ignores a malformed record rather than poisoning the restore", async () => {
    const good = make("good", "2026-07-05T10:00:00.000Z");
    writeLessonsMirror([good]);
    // Splice a junk entry in alongside the valid one.
    const path = [...files.keys()][0];
    const blob = JSON.parse(files.get(path)!) as { lessons: unknown[] };
    blob.lessons.push({ id: "", nonsense: true });
    files.set(path, JSON.stringify(blob));

    const back = await readLessonsMirror();
    expect(back?.map((l) => l.title)).toEqual(["good"]);
  });

  it("reads as nothing-to-restore when never written", async () => {
    expect(await readLessonsMirror()).toBeNull();
  });

  it("takes the mirror with it when the account is renamed", async () => {
    accountScope.switchTo("ken");
    writeLessonsMirror([make("A", "2026-07-05T10:00:00.000Z")]);
    expect(files.size).toBe(1);

    accountScope.rename("ken", "kenny");
    expect(files.size).toBe(1);
    expect((await readLessonsMirror())?.map((l) => l.title)).toEqual(["A"]);

    // Signing out must leave nothing: without the rename hook the transcript file
    // stayed under u<hash("ken")>, unreachable by the purge for ever.
    accountScope.switchTo(null);
    expect(files.size).toBe(0);
  });

  it("does not fold one scope's lessons into another that switched in mid-read", async () => {
    // reload() starts an account's hydrate on every scope switch, and the file is
    // a term of transcripts crossing the native bridge. A sign-out landing while
    // it is in flight — the strike sign-out on a slow re-validation, a fast manual
    // one — used to complete the read against the ANONYMOUS list: the account's
    // lessons were unioned in, saved under the bare key and the anonymous mirror,
    // and shown signed out on a shared device until the next sign-in erased them.
    accountScope.switchTo("ken");
    writeLessonsMirror([make("A", "2026-07-05T10:00:00.000Z")]);
    useLessons.setState({ lessons: [] }); // evicted; the mirror is all that is left

    const reading = hydrateLessonsFromMirror(); // …started under ken
    accountScope.switchTo(null); // …and the sign-out lands mid-read
    await reading;
    await settle();

    expect(useLessons.getState().lessons).toEqual([]);
    expect(await readLessonsMirror()).toBeNull(); // nothing written under anonymous
  });

  it("clear drops the account's copy", async () => {
    writeLessonsMirror([make("A", "2026-07-05T10:00:00.000Z")]);
    expect(await readLessonsMirror()).not.toBeNull();
    clearLessonsMirror(null);
    expect(await readLessonsMirror()).toBeNull();
  });

  it("follows a username change, so the sign-out purge still finds it", async () => {
    accountScope.switchTo("ada");
    useLessons.getState().add(make("A", "2026-07-05T10:00:00.000Z"));
    await settle();

    accountScope.rename("ada", "adele");
    await settle();
    useLessons.getState().add(make("B", "2026-07-12T10:00:00.000Z")); // still saving, new name
    await settle();

    // ONE file, not two: the rename moved it rather than leaving an orphan under
    // the old name — which is the file the sign-out purge would otherwise delete,
    // while the live one stayed on the device for the next holder of that username.
    expect(files.size).toBe(1);
    expect((await readLessonsMirror())?.map((l) => l.title)).toEqual(["B", "A"]);

    accountScope.switchTo(null); // sign-out
    await settle();
    expect(files.size).toBe(0);
  });
});
