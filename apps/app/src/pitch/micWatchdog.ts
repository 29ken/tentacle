/**
 * Is the open microphone still actually feeding us audio — and if not, what
 * should we do about it?
 *
 * A live mic can go deaf without anything reporting an error, which is what
 * made this necessary: the tuner said it was listening, the readout stayed
 * blank however hard you played, and the only cure was leaving the view.
 * Three ways it happens on iOS, none of which raise so much as an event:
 *
 *  • **The AudioContext is parked.** Leaving the app suspends the WKWebView and
 *    iOS deactivates our audio session, so the context lands in "suspended" or
 *    the WebKit-only "interrupted" state. Nothing resumes it on the way back —
 *    the MediaStream is still live, the worklet just never runs again.
 *  • **The capture track was taken.** A phone call, Siri, or another app
 *    grabbing the mic leaves the track `muted` (silence forever) or `ended`.
 *  • **The audio session lost its record category** — see the restart path in
 *    usePitch, which re-asserts `.playAndRecord` on the way through.
 *
 * The worklet posts a frame every hop (~21 ms) whether or not there is any
 * sound — silence still carries an RMS — so "no frames" is an unambiguous
 * liveness signal that a quiet room can never fake. This module holds the
 * decision as a pure function so it can be tested without a real mic.
 */

/** No worklet frame for this long ⇒ the audio path is dead, not merely quiet. */
export const STALL_MS = 1200;
/** How often to look. Cheap: a timestamp comparison and two property reads. */
export const WATCH_MS = 400;
/** How long after a start / a return to the screen before we judge the mic. */
export const GRACE_MS = 700;
/** Backoff grace once the cheap fixes have not worked, so we don't spin. */
export const LONG_GRACE_MS = 2500;
/** Last-resort grace: something outside our reach is holding the mic. */
export const IDLE_GRACE_MS = 8000;
/** Resume attempts before we stop being gentle and reopen the mic. */
export const RESUME_TRIES = 3;
/** Recovery attempts after which we back off to LONG_GRACE_MS between tries. */
export const BACKOFF_AFTER = 5;
/** …and after which we back off further still (see graceAfter). */
export const IDLE_AFTER = 10;

export interface MicHealth {
  /** `performance.now()` at the moment of the check. */
  now: number;
  /** `performance.now()` of the most recent worklet frame. */
  lastFrameAt: number;
  /** Don't judge before this time — the pipeline was just (re)started. */
  graceUntil: number;
  /** `AudioContext.state`; iOS/WebKit adds a non-standard "interrupted". */
  ctxState: string;
  /** False once the capture track has ended or been muted out from under us. */
  trackLive: boolean;
  /** Consecutive recovery attempts since the last live frame. */
  attempts: number;
}

export type MicAction =
  /** Frames are flowing — leave it alone. */
  | "ok"
  /** Too early to tell (inside the grace window). */
  | "wait"
  /** Parked context: `resume()` is all it needs. */
  | "resume"
  /** Nothing is coming — release the mic and open it again. */
  | "restart";

export function micAction(h: MicHealth): MicAction {
  if (h.now < h.graceUntil) return "wait";
  // A muted or ended track never un-deafens itself, and the context state is
  // beside the point once the audio has been taken away — so check it first.
  if (!h.trackLive) return "restart";
  if (h.now - h.lastFrameAt < STALL_MS) return "ok";
  // Stalled. A parked context is the common case and the cheap fix, but a
  // resume can be refused while an interruption is still in force, so give it a
  // few tries before paying for a full reopen.
  if (h.ctxState !== "running" && h.ctxState !== "closed" && h.attempts < RESUME_TRIES) {
    return "resume";
  }
  return "restart";
}

/**
 * How long to leave the next check alone after `attempts` recovery attempts.
 *
 * Recovery never gives up — a mic held by something else (another listening tool,
 * another app) frees up eventually, and the player is sitting there waiting for a
 * reading — but it does slow right down. Retrying every 400 ms for the rest of a
 * practice session would churn the mic (and its orange indicator) for nothing.
 */
export function graceAfter(attempts: number): number {
  if (attempts >= IDLE_AFTER) return IDLE_GRACE_MS;
  return attempts >= BACKOFF_AFTER ? LONG_GRACE_MS : GRACE_MS;
}
