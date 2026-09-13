/**
 * The KEYBOARD's half of the page organizer (see PageOrganizer).
 *
 * WHY IT EXISTS: reordering a scan's pages was a pointer drag and nothing else — press-and-hold
 * a tile, carry it, drop it. A physical keyboard, iPadOS Full Keyboard Access and switch control
 * can do none of that, and the tiles were not even focusable, so Tab went from the header
 * straight past the whole gallery: selecting, duplicating, cropping, deleting and reordering
 * pages were all unreachable without a pointer. The organizer is the app's only pages screen, so
 * that is the entire feature, not a corner of it.
 *
 * A drag has no keyboard equivalent, so the equivalent is built out of single steps: move the
 * focused page one slot at a time. The modifier is what keeps that from fighting the browser —
 * a bare arrow scrolls the gallery (and moves focus in Full Keyboard Access), so the move is
 * asked for with Ctrl, Cmd or Alt held, the same shape as "move this item" in a file manager.
 *
 * Pure and DOM-free, like `pageOrganizerDrag`: the component around it cannot be unit-tested in
 * this project (no jsdom), so the decisions that make the gallery usable without a pointer live
 * where vitest can pin them.
 */

/** What a key press on a focused page tile asks for, or null for "not ours — leave it alone". */
export type TileKeyAction = "activate" | "moveBack" | "moveForward";

/** The parts of a keyboard event this decision reads — so a test needs no DOM event. */
export interface TileKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Enter and Space press the tile, exactly as they press any button — a `role="button"` that
 * does nothing on Enter is the classic broken-custom-control failure.
 *
 * The arrows move the page ONE SLOT, and only with Ctrl/Cmd/Alt held: unmodified arrows must
 * keep scrolling the gallery and moving focus, or a keyboard user could not read a long score's
 * pages at all. Both axes map to the same move because the gallery is a wrapping grid — up is
 * "earlier" and down is "later" in exactly the way left and right are, and asking a user to
 * know whether their page sits at the end of a row is asking them to see the layout.
 */
export function tileKeyAction(e: TileKey): TileKeyAction | null {
  if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") return "activate";
  const move = e.ctrlKey === true || e.metaKey === true || e.altKey === true;
  if (!move) return null;
  if (e.key === "ArrowLeft" || e.key === "ArrowUp") return "moveBack";
  if (e.key === "ArrowRight" || e.key === "ArrowDown") return "moveForward";
  return null;
}

/**
 * `list` with the item at `from` moved by `delta` slots, or null when that is not a move.
 *
 * Null rather than an unchanged copy on purpose: the caller uses it to decide whether anything
 * happened at all — whether to fire the haptic, and whether to leave `items` at the same
 * reference so React skips a re-render of every tile. Moving the first page earlier (or the last
 * one later) is a no-op and must not read as a change; it is the natural end of the gesture.
 */
export function movedBy<T>(list: readonly T[], from: number, delta: number): T[] | null {
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return null;
  const to = from + delta;
  if (to < 0 || to >= list.length || delta === 0) return null;
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** What the hardware Back key asks the organizer for — see `organizerBack`. */
export type OrganizerBack = "hold" | "keepEditing" | "askToSave" | "close";

/**
 * Android Back leaves the organizer the way Done does: through the Save / Save as a copy /
 * Discard sheet when an arrangement is pending, never past it. The claim used to call the
 * close handler outright — the Discard button's own — and minutes of reordering and
 * cropping went with the platform's most common "go back", with none of the prompt Done and
 * Escape both insist on. With that sheet already up, Back means "Keep editing", the gentler
 * of its answers; while a copy is being written it means nothing, because unmounting the
 * sheet mid-save is the one thing worse than discarding.
 */
export function organizerBack(busy: boolean, closing: boolean, changed: boolean): OrganizerBack {
  if (busy) return "hold";
  if (closing) return "keepEditing";
  return changed ? "askToSave" : "close";
}
