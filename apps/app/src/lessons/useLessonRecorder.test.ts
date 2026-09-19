/**
 * The bitrate a lesson take is recorded at is REQUESTED, not left to the platform,
 * and the elapsed-time warning assumes the rate that was requested — one constant,
 * read by both. The options are a pure function; that the recorder is built from
 * them is pinned by scanning the source, since a hook needs a DOM to run and there
 * is no component harness here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ASSUMED_TAKE_KBPS } from "./oversizedTake.ts";
import { lessonRecorderOptions } from "./useLessonRecorder.ts";

const SRC = readFileSync(new URL("./useLessonRecorder.ts", import.meta.url), "utf8");

describe("lessonRecorderOptions", () => {
  it("asks for the bitrate the cap estimate assumes — one source of truth", () => {
    // An unrequested take is 192 kbit/s AAC on iOS (WebKit's converter default at
    // 44.1/48 kHz), which puts 80 MiB at ~58 minutes — before a warning computed
    // at 64 could ever appear. The request and the estimate must agree by name.
    expect(lessonRecorderOptions("audio/mp4").audioBitsPerSecond).toBe(ASSUMED_TAKE_KBPS * 1000);
    expect(lessonRecorderOptions("").audioBitsPerSecond).toBe(ASSUMED_TAKE_KBPS * 1000);
  });

  it("names the mime only when the device offered one", () => {
    expect(lessonRecorderOptions("audio/mp4")).toEqual({
      mimeType: "audio/mp4",
      audioBitsPerSecond: ASSUMED_TAKE_KBPS * 1000,
    });
    // No supported candidate: the browser picks its own container, but the rate
    // is still asked for.
    expect(lessonRecorderOptions("")).not.toHaveProperty("mimeType");
  });
});

describe("the recorder", () => {
  it("is built from those options, on every path", () => {
    // A constant nothing reads proves nothing: the one MediaRecorder this hook
    // constructs must take the options object, and no bare `new MediaRecorder(stream)`
    // may remain to fall back to the platform default.
    expect(SRC).toMatch(/new MediaRecorder\(stream, lessonRecorderOptions\(mime\)\)/);
    expect(SRC).not.toMatch(/new MediaRecorder\(stream\)/);
  });
});
