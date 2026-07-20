/**
 * Which of the pointers a gesture thinks it is holding are actually still down.
 *
 * THE WEDGE THIS UNSTICKS. The reader freezes ALL canvas work for the life of a pinch —
 * `reconcile`, `renderPage` and the scroll handler's `apply` every one of them early-return
 * while the gesture flag is set — because a pdf.js rasterisation mid-pinch is a multi-ms
 * main-thread block that stalls the zoom. The flag is cleared in exactly one way: the pointer
 * map draining to empty in a pointerup/pointercancel handler. So a single pointerup that never
 * reaches those handlers (capture lost, the event's target detached before it fired, the
 * dropped-event class WebKit is known for) leaves the flag set FOR THE LIFE OF THE READER.
 * Nothing renders again, nothing is released again, and every page turn shows a placeholder or
 * an empty host — the same persistent-blank symptom the scroll watchdog was added to cure,
 * reached through the other flag. Its sibling `scrollingRef` got an unconditional timer for
 * precisely this; this is that timer's liveness test.
 *
 * WHY NOT A PLAIN TIMEOUT: fingers legitimately rest. A reader who pinches to a comfortable
 * size and holds it still while reading a bar sends no pointer events for seconds, and a
 * time-based watchdog would call that gesture over, resume rendering under live fingers, and
 * reintroduce the stall it exists to prevent. So liveness is asked of the POINTER, not the clock.
 *
 * `hasCapture` is that question, answered by the DOM: a captured pointer keeps its capture for
 * exactly as long as it is down (the browser releases it implicitly on pointerup/pointercancel,
 * whether or not our handler ever saw the event) and loses it the moment the capturing element
 * leaves the document. So "we captured it and it no longer holds the capture" means "this
 * pointer is gone", with no false positive for a finger held still.
 *
 * A pointer we never managed to capture (`setPointerCapture` is best-effort and can throw)
 * cannot be judged this way, so it is left alone: a watchdog that guesses would end real
 * gestures, which is worse than the rare wedge it would cure.
 */
export const deadPointers = (
  ids: Iterable<number>,
  hasCapture: (id: number) => boolean | undefined,
): number[] => {
  const out: number[] = [];
  for (const id of ids) {
    // `undefined` = never captured, so unknowable — not dead. `false` = captured and released.
    if (hasCapture(id) === false) out.push(id);
  }
  return out;
};

/**
 * How often the watchdog asks. Half a second is far below the threshold at which a reader
 * notices the reader is stuck, and the check itself is a couple of map lookups per live
 * pointer — cheaper than the single `querySelector` per claimed page that reconcile already
 * does on every scroll settle.
 */
export const GESTURE_WATCHDOG_MS = 500;
