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
 *   per-session and one-way: a user who puts the Pencil down mid-session keeps finger-panning,
 *   which is the right error — a stray line drawn by a palm is work destroyed and hunted for,
 *   whereas a finger that pans when the user wanted to draw is instantly obvious and instantly
 *   retried.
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
export type AnnotTool = "select" | "stamp" | InkTool | "tape" | "eraser";

/** What a pointer stream should actually be treated as. */
export type PointerAction = "stamp" | "draw" | "erase" | "pan";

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
 * Only in a finger-only session: a writer tool is armed (`drawing`, the surface's own
 * `tool !== "select"`) AND no Pencil has ever been seen. There a finger's drag is a stroke, so
 * the scroll container is frozen and the custom zoom gestures stand down or they'd fight the
 * stroke. The moment a Pencil is in use this is FALSE even with a writer armed: the pen draws on
 * the overlay (a captured, preventDefault-ed pointer that never scrolls) and the finger gets
 * navigation back — pan AND pinch/double-tap zoom, the GoodNotes split.
 *
 * WHY IT IS ITS OWN FUNCTION: after `penSeen` latches, the tool is permanently a writer (the ✋
 * read tool is removed, see `selectToolOffered`), so `drawing` alone is true for the rest of the
 * session. Gating zoom on bare `drawing` therefore left the finger able to pan but never zoom
 * once a Pencil had been seen. This predicate is the one the scroll lock and both zoom gates now
 * share, so they cannot drift apart again.
 */
export const fingerDrawLock = (drawing: boolean, penSeen: boolean): boolean => drawing && !penSeen;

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
  /** Has a `pen` pointer been observed on this surface at any point this session? */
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

/**
 * Whether the bar offers the read-only ✋ ("Read") tool at all.
 *
 * It exists for EXACTLY ONE case: a surface with no palm-rejection signal — a phone, or an
 * iPad before any Pencil has touched the glass — where a finger is the only pointer there is,
 * so the user needs a manual toggle between drawing and navigating. Once a Pencil has been
 * seen, navigation is automatic (a finger pans; see `routePointer`), and a manual read mode is
 * then a dead button whose only effect is to strand the Pencil in a non-writing state — so it
 * is removed, which is what GoodNotes and Newzik do.
 *
 * HONEST LIMITATION, stated because it shapes the whole design: there is no web API in
 * WKWebView that reveals a paired Pencil BEFORE it touches the screen. So "a Pencil has been
 * seen" can only ever be the first-pen-contact latch (`isPenPointer`), not a capability query.
 * That is not a shortcut around a better API — it is the same thing GoodNotes effectively does,
 * because an app cannot know a Pencil exists until it draws with it.
 */
export const selectToolOffered = (penSeen: boolean): boolean => !penSeen;
