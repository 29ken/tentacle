/**
 * The small decisions the performing stage's render makes about its own state, kept
 * out of the component so they can be pinned without a DOM.
 */
import type { LivePhase } from "./useLiveScore.ts";

/** The line the tuner shows for a mic that would not open — one phrase across the app. */
export const MIC_UNAVAILABLE = "Mic unavailable — allow microphone access in Settings";

/**
 * What the idle banner says about a run that never started.
 *
 * `useLiveScore.start` aborts a run whose microphone did not come up — counting in over
 * a dead mic would grade every note missing and file a 0 — and lands back on idle with
 * the reason left in `error`. For every piece with notation that Play is pressed from
 * the stage, an opaque full-screen overlay; the setup page underneath is the only place
 * that rendered the reason, so from where the player stood the count-in flashed for a
 * frame and Play simply did nothing, every time. The stage has to say it itself.
 *
 * Only while idle: a run that is sounding has a live mic by definition, and a stale
 * message under the metronome would contradict what the player can hear.
 */
export function idleMicNotice(live: { phase: LivePhase; error: string | null }): string | null {
  if (live.phase !== "idle" || !live.error) return null;
  return MIC_UNAVAILABLE;
}

/**
 * The dialog semantics of the stage's root, following whether it is SHOWING.
 *
 * The stage is mounted early and shown late, and while hidden it is `visibility: hidden`
 * and `aria-hidden` — but a modal role does not know about visibility. Android Back
 * (ui/hardwareBack) decides whether the shell may answer a press by asking the document
 * for any `[aria-modal="true"]`, at press time, with no visibility check: it is the one
 * honest answer to "is something covering the screen", because the surfaces that carry
 * it are portalled and never tell the shell they went up. A hidden stage that still
 * claimed to be a modal therefore held every Back press on the play-along setup screen
 * and on ScalePractice for as long as the notation was loaded — the press found no
 * claim of its own, the shell saw a "modal" and did nothing, and Back was simply dead
 * on the two most-used practice screens. So the role and the modal flag exist only
 * while the stage is actually on screen; hidden, it is an ordinary inert box.
 */
export function stageDialogAttrs(open: boolean): {
  role: "dialog" | undefined;
  "aria-modal": "true" | undefined;
  "aria-hidden": boolean;
} {
  return {
    role: open ? "dialog" : undefined,
    "aria-modal": open ? "true" : undefined,
    "aria-hidden": !open,
  };
}
