/**
 * One stop per take.
 *
 * `MediaRecorder.stop()` flips the recorder to "inactive" straight away but delivers
 * the audio a task later — and a lesson take is started with no timeslice, so that
 * final `dataavailable` carries the WHOLE recording. In between sits a window where a
 * second stop() sees an inactive recorder over an empty chunk buffer and concludes,
 * wrongly, that nothing was recorded: a double tap on "Stop & process" was enough to
 * tell a student their lesson was lost while it was still arriving. A lesson cannot be
 * re-recorded, so that is the worst sentence this screen can say.
 *
 * The gate collapses every stop of one take onto the first — they await the same
 * settle and resolve with the same take, and the buffer is drained exactly once.
 * `reset()` opens it again for the next recording.
 */
export interface StopGate {
  /** Run `settle` on the first stop of a take; every later stop gets that promise. */
  stop: (settle: () => Promise<Blob | null>) => Promise<Blob | null>;
  /** A new take is starting — the next stop runs `settle` again. */
  reset: () => void;
}

export function createStopGate(): StopGate {
  let settling: Promise<Blob | null> | null = null;
  return {
    stop: (settle) => (settling ??= settle()),
    reset: () => {
      settling = null;
    },
  };
}
