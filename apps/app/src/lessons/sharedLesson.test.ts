import { describe, expect, it, vi } from "vitest";
import { runSharedLesson, sharedExt } from "./sharedLesson.ts";

const clip = { name: "New Recording 4.m4a" };

function spies() {
  return {
    consume: vi.fn(),
    save: vi.fn(),
    process: vi.fn(),
    hold: vi.fn(),
  };
}

describe("runSharedLesson", () => {
  it("touches nothing while a lesson is still unfinished", () => {
    // The loss this guards. Tuesday's lesson is recorded in the room, its upload
    // fails, and it waits in the app's one pending slot with its audio in
    // IndexedDB. On the way home an unrelated voice memo is shared in — a route
    // that never passes the Record/Import buttons, which are disabled for exactly
    // this reason — and importing it mints a new id, deletes Tuesday's audio and
    // overwrites the marker that was the only reference to it.
    const a = spies();
    runSharedLesson(clip, { pending: true, processingAccepted: true }, a);
    expect(a.process).not.toHaveBeenCalled();
    expect(a.save).not.toHaveBeenCalled();
    // Not consumed either: the share store is holding the only copy this app has,
    // and clearing it before the slot is free would throw the share away as well.
    expect(a.consume).not.toHaveBeenCalled();
    expect(a.hold).toHaveBeenCalledWith(expect.stringMatching(/finish or discard/i));
  });

  it("holds it before the first-use question too", () => {
    // The unanswered-question branch saves rather than uploads, and saving is
    // where the outgoing recording is deleted — so this half is if anything the
    // more dangerous of the two.
    const a = spies();
    runSharedLesson(clip, { pending: false, processingAccepted: false }, a);
    expect(a.save).toHaveBeenCalledWith(clip, "m4a");

    const busy = spies();
    runSharedLesson(clip, { pending: true, processingAccepted: false }, busy);
    expect(busy.save).not.toHaveBeenCalled();
    expect(busy.consume).not.toHaveBeenCalled();
    expect(busy.hold).toHaveBeenCalled();
  });

  it("imports a share when the slot is free", () => {
    const a = spies();
    runSharedLesson(clip, { pending: false, processingAccepted: true }, a);
    expect(a.consume).toHaveBeenCalled();
    expect(a.process).toHaveBeenCalledWith(clip, "m4a");
    expect(a.hold).not.toHaveBeenCalled();
  });
});

describe("sharedExt", () => {
  it("reads the extension, lowercased, and falls back to m4a on an empty tail", () => {
    expect(sharedExt("lesson.M4A")).toBe("m4a");
    expect(sharedExt("2 Aug lesson.mp3")).toBe("mp3");
    expect(sharedExt("lesson.")).toBe("m4a");
  });
});
