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

/** What the annotation surface is currently set to do. `select` is the read-only default. */
export type AnnotTool = "select" | "stamp" | InkTool | "eraser";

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

/** The action a tool performs when the pointer IS allowed to act on the sheet. */
function actionFor(tool: AnnotTool): PointerAction {
  switch (tool) {
    case "stamp":
      return "stamp";
    case "pen":
    case "highlighter":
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
