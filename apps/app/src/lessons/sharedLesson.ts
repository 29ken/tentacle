/**
 * What Lessons does with a file shared INTO the app (Voice Memos / Files →
 * "Copy to Tentacle") when it picks one up.
 *
 * The rule lives here, out of the view's effect, because it turns on state that
 * effect used not to look at and because it is the only route into the lesson
 * store that no button guards — so it has to be readable, and testable, on its own.
 *
 * Lessons has exactly ONE unfinished-lesson slot: state/lessons.ts keeps a single
 * pending marker, and that marker is the only reference to the recording sitting in
 * IndexedDB. Anything that starts a second lesson while one is unfinished therefore
 * destroys the first — its audio is deleted to keep it from orphaning, and the
 * marker is overwritten. The Record and Import buttons are disabled for exactly
 * that reason; a share never passes them, so it needs the same refusal spelled out.
 *
 * Holding the share is the safe half of the trade, and it is not close. The file
 * behind a share survives being held: only the iOS Inbox COPY is deleted on the way
 * in (state/useSharedImport), so the original is still in Voice Memos and can be
 * shared again. The recording in the pending slot has no other copy anywhere — it
 * was made in the room, its transcript failed, and the unfinished-lesson card is
 * the only way back to it.
 */

/** Everything the caller can do with a share, named so the rule below reads. */
export interface SharedLessonActions<F> {
  /** Take the file out of the share store — it has been dealt with. */
  consume: () => void;
  /** Put it in the pending slot WITHOUT uploading it: the first-use question has
   *  no answer yet, and the unfinished-lesson card asks it before anything reaches
   *  the transcription providers. */
  save: (file: F, ext: string) => void;
  /** Store it and transcribe it. */
  process: (file: F, ext: string) => void;
  /** Say why nothing happened, leaving the share where it is. */
  hold: (message: string) => void;
}

/**
 * Held, not refused: the share stays in `usePendingShare`, so finishing or
 * discarding the unfinished lesson frees the slot and the shared lesson starts on
 * its own. Nothing else could start it — a share has no button of its own.
 */
export const SHARE_HELD_MESSAGE =
  "There's room for one unfinished lesson at a time — finish or discard the one below, " +
  "and the lesson you just shared in will start straight after.";

/** The extension the transcriber is told the audio is in. Voice Memos hands over
 *  ".m4a", which is also what an empty tail falls back to. */
export function sharedExt(name: string): string {
  return (name.split(".").pop() || "m4a").toLowerCase();
}

export function runSharedLesson<F extends { name: string }>(
  file: F,
  state: {
    /** A recording is already in the single unfinished-lesson slot. */
    pending: boolean;
    /** This account has answered the first-use question about uploading a lesson. */
    processingAccepted: boolean;
  },
  actions: SharedLessonActions<F>,
): void {
  if (state.pending) {
    actions.hold(SHARE_HELD_MESSAGE);
    return;
  }
  actions.consume();
  const ext = sharedExt(file.name);
  if (state.processingAccepted) actions.process(file, ext);
  else actions.save(file, ext);
}
