/**
 * Who gets to draw: the pen/finger policy, as a pure decision table.
 *
 * WHY THIS IS A MODULE AND NOT AN `if` IN A POINTER HANDLER: it is a product decision with a
 * genuinely bad failure mode in each direction, and it is unverifiable in this environment —
 * there is no jsdom, and `pointerType: "pen"` cannot be produced without an actual Apple
 * Pencil on an actual iPad. So the rule is written where a test can pin every case, and the
 * component keeps no branching of its own. When Ken tries it on the iPad and wants palm
 * rejection to feel different, this table is the thing that changes.
 *
 * THE POLICY, and the reasoning:
 *
 *   Pen always draws. A Pencil touching the glass is unambiguous intent — nobody scrolls with
 *   the Pencil tip — so it is routed to the active tool no matter what, including when the
 *   tool is "select". This is what every drawing app on iPadOS does and what the hand expects.
 *
 *   Finger pans ONCE A PEN HAS BEEN SEEN. This is the palm-rejection half, and it is latched
 *   rather than asked per-event because there is no reliable per-event signal: a resting palm
 *   arrives as an ordinary `touch` pointer, indistinguishable from a deliberate finger. Once
 *   this device has produced a `pen` pointer we know a Pencil is in the room, so the honest
 *   reading of a touch is "that is the hand holding the iPad" and it scrolls. The latch is
 *   device-wide and remembered: a user who puts the Pencil down mid-session keeps finger-panning
 *   until they say otherwise, which is the right error — a stray line drawn by a palm is work
 *   destroyed and hunted for, whereas a finger that pans when the user wanted to draw is instantly
 *   obvious, instantly retried, and one tap away from being remembered for good.
 *
 *   Finger draws when NO pen has been seen. Without this, every phone user and every iPad user
 *   without a Pencil would find the annotation tools completely inert, which is a far worse
 *   failure than a stray palm mark on a device that has no palm-rejection signal to offer.
 *
 * `mouse` is treated as deliberate, like a pen: a cursor cannot rest on the glass by accident.
 */
import type { InkTool } from "../annot/types.ts";

/** What the annotation surface is currently set to do. `select` is the read-only default.
 *  `tape` lays an opaque cover-up strip; it draws a stroke like the ink tools. */
export type AnnotTool = "select" | "stamp" | "text" | InkTool | "tape" | "eraser";

/** What a pointer stream should actually be treated as. */
export type PointerAction = "stamp" | "text" | "draw" | "erase" | "pan";

/**
 * Whether an unrecognised pointer type is trusted to draw.
 *
 * WebKit has shipped `""` and vendor-specific values for `pointerType` over the years, and a
 * future stylus could arrive as something new. Defaulting an UNKNOWN type to the deliberate
 * branch (draw) rather than to pan means the tools keep working on a browser we have not seen,
 * at the cost of a stray mark on a hypothetical device we also have not seen. Inert tools are
 * the failure users report as "the feature is broken"; a stray mark is the one they undo.
 */
export const UNKNOWN_POINTER_DRAWS = true;

/** Does this pointer type indicate a deliberate, precise contact? */
export function isDeliberatePointer(pointerType: string | undefined): boolean {
  if (pointerType === "pen" || pointerType === "mouse") return true;
  if (pointerType === "touch") return false;
  return UNKNOWN_POINTER_DRAWS;
}

/**
 * The effective "a Pencil has been seen" for routing, given the TWO latches a surface keeps.
 *
 * WHY TWO, AND WHY THEY MUST BE OR'D: a surface owns a reactive `penSeen` (it drives the tool
 * bar and the finger's touch-action, and it re-renders) AND a synchronous ref (the only value a
 * `pointerdown` handler can read before React commits). They can momentarily DISAGREE, and every
 * disagreement points the same way — the reactive latch is ahead of the ref:
 *
 *   - The Pencil first arms the writer somewhere OTHER than this overlay. On the notation
 *     surface a Pencil in read mode lands on the sheet BENEATH the (pointer-transparent) overlay,
 *     which latches the parent's `penSeen` and flips the tool to a writer. The overlay becomes
 *     interactive only afterwards, so it never saw that pen event and its own ref is still false.
 *   - A remount (a flagged/url change briefly nulls the overlay) resets the local ref to false
 *     while the parent's latch persists true.
 *
 * Routing on the ref ALONE in either case reads `penSeen=false` and a resting palm/finger is sent
 * to the active writer — a stray mark in Pencil-only mode, the exact promise this table exists to
 * keep. Either latch being set means a Pencil is in the room, so the honest reading is the OR:
 * once anyone has seen the pen, a bare finger navigates. (The ref alone is still needed for the
 * pen's OWN first stroke, where the reactive latch has not committed yet — hence not "prop only".)
 */
export const penSeenForRouting = (latched: boolean, localRef: boolean): boolean =>
  latched || localRef;

/**
 * Is the FINGER itself the drawing tool right now — so it must NOT also navigate (scroll/zoom)?
 *
 * True only when a writer tool is armed (`drawing`, the surface's own `tool !== "select"`) AND the
 * finger is NOT demoted to navigation (`penMode` off — the "Draw with finger" toggle is ON). There
 * a finger's drag is a stroke, so the scroll container is frozen and the custom zoom gestures stand
 * down or they'd fight the stroke. The moment the finger navigates instead (`penMode` on, the
 * Pencil writing) this is FALSE even with a writer armed: the pen draws on the overlay (a captured,
 * preventDefault-ed pointer that never scrolls) and the finger gets navigation back — pan AND
 * pinch/double-tap zoom, the GoodNotes split.
 *
 * WHY IT IS ITS OWN FUNCTION: `drawing` is true the whole time the tools are open (the bar always
 * has a writer armed), so gating zoom on bare `drawing` left the finger able to pan but never zoom
 * whenever the finger was set to navigate. This predicate is the one the scroll lock and both zoom
 * gates share, so they cannot drift apart.
 */
export const fingerDrawLock = (drawing: boolean, fingerNavigates: boolean): boolean =>
  drawing && !fingerNavigates;

/**
 * Does a NEW contact turn a finger-drawn stroke into a two-finger NAVIGATION gesture?
 *
 * The other half of "Draw with finger". With the finger armed as the writer the drawing surface is
 * `touch-action: none` for the whole session — that is what stops iOS deciding a 1cm drag is a
 * scroll and killing the line — and the finger's native pinch-zoom dies with it. So zooming was
 * simply unreachable while the ✋ toggle was on: you had to turn drawing off, zoom, and turn it back
 * on. One finger draws; the SECOND finger means zoom, which is how GoodNotes reads the same two
 * contacts and what the hand already expects.
 *
 * The stroke the first finger began is DISCARDED, not committed. It is at most the flick laid down
 * in the moment before its partner landed, and committing it would leave a stray mark on the page
 * every single time the user zoomed — a mark they then have to notice, hunt down and undo.
 *
 * A DELIBERATE pointer never hijacks: a Pencil landing beside a finger is a writer, not a pinch.
 * And once the Pencil is the writer (`fingerWrites` false) a bare touch is a resting palm again,
 * which must stay swallowed rather than zoom the page out from under a live line.
 */
export const secondFingerNavigates = (
  pointerType: string | undefined,
  fingerWrites: boolean,
): boolean => fingerWrites && !isDeliberatePointer(pointerType);

/** What the finger(s) currently on the glass are asking the surface to do. */
export type FingerGesture = "pinch" | "pan" | "turn" | "none";

/**
 * What the FINGERS do once a Pencil is in the room and the drawing surface is `touch-action:
 * none` — so every native gesture is off and the component drives them by hand.
 *
 * WHY THIS EXISTS AS A PURE TABLE: this is the GoodNotes split's second half. A pen holds
 * `touch-action: none` for the whole stroke (that is what stops iOS deciding a 1cm drag is a
 * scroll and firing `pointercancel` mid-line), which necessarily kills the native finger
 * scroll/zoom too — so the finger's pan, pinch and page-turn all have to be synthesised from
 * raw pointers. The rule for WHICH of the three a given moment is has one genuinely non-obvious
 * case (one finger means PAN when zoomed but TURN THE PAGE at fit), and it is identical on both
 * the raster and the notation surface, so it lives here where a test can pin it rather than
 * being re-derived in two pointer handlers that could drift apart.
 *
 *   - Two or more fingers → pinch-zoom, always. (A pen plus a palm must be filtered to finger
 *     pointers by the caller BEFORE counting, or a rest-and-write reads as a two-finger pinch;
 *     see the surfaces' pointer bookkeeping.)
 *   - One finger, already zoomed in → pan the enlarged page.
 *   - One finger, at fit → a swipe that turns the page (drives the scroll container).
 *   - No fingers → nothing.
 */
export const fingerGesture = (fingerCount: number, zoomed: boolean): FingerGesture =>
  fingerCount >= 2 ? "pinch" : fingerCount === 1 ? (zoomed ? "pan" : "turn") : "none";

/** The action a tool performs when the pointer IS allowed to act on the sheet. */
function actionFor(tool: AnnotTool): PointerAction {
  switch (tool) {
    case "stamp":
      return "stamp";
    // A single tap that names WHERE the note goes; the surface then asks for the words. Same
    // one-shot shape as a stamp, which is why it routes identically for pen vs finger.
    case "text":
      return "text";
    case "pen":
    case "fountain":
    case "highlighter":
    case "tape":
      return "draw";
    case "eraser":
      return "erase";
    case "select":
      return "pan";
  }
}

export interface RouteInput {
  tool: AnnotTool;
  pointerType: string | undefined;
  /** Is the Pencil the writing tool right now — i.e. is the finger demoted to navigation? Every
   *  caller passes `penMode` (see `penPresence.ts`), not the raw sighting latch: the sighting only
   *  decides whether the toggle is worth showing, whereas THIS is the answer the user can revoke. */
  penSeen: boolean;
}

/** The whole policy, in one place. See the module note for why each branch is what it is. */
export function routePointer({ tool, pointerType, penSeen }: RouteInput): PointerAction {
  if (isDeliberatePointer(pointerType)) return actionFor(tool);
  // A finger, on a device where a Pencil has been used: almost certainly the hand.
  if (penSeen) return "pan";
  return actionFor(tool);
}

/**
 * Should this pointer stream be recorded into the pen-seen latch?
 *
 * Only a genuine `pen` flips it. Mouse must not: a desktop user with no stylus would otherwise
 * latch the surface into finger-pans-only the first time they clicked, which on a touchscreen
 * laptop makes the tools inert for no reason.
 */
export const isPenPointer = (pointerType: string | undefined): boolean => pointerType === "pen";

/**
 * The tool a surface arms itself with the instant a Pencil is first seen, IF it was parked in
 * the read-only `select` mode at that moment.
 *
 * A Pencil on the glass means the player came to write, not to read — GoodNotes, Newzik and
 * every note-taking app make the pen a writing tool the moment the stylus arrives. `pen` (not
 * the highlighter or a stamp) is the least surprising of the writers: it does on the screen
 * what a pencil does on paper, so a Pencil that lands in this default is never in a mode the
 * user has to undo before their first stroke means anything.
 */
export const WRITER_DEFAULT_TOOL: InkTool = "pen";
