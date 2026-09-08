/**
 * Hold Tab inside a full-screen modal dialog.
 *
 * Pass the ref of the `role="dialog" aria-modal="true"` element. The dialogs
 * that use this already move focus in on mount and restore it on unmount; this
 * is the missing middle — without it Tab walks straight out of the sheet and
 * into the screen it covers. Listens on the document (not the dialog) so a Tab
 * pressed while focus has already escaped still pulls it back.
 */
import { useEffect, type RefObject } from "react";
import { nextTrapStop, trapHolds } from "./focusTrap.ts";

/** Every trap currently up, so a dialog nested in another can take the Tab off
 *  it (see trapHolds — arrival order gets this backwards). */
const live: RefObject<HTMLElement | null>[] = [];

/** What a Tab can land on, before the disabled/hidden/negative-tabindex filter. */
const FOCUSABLE = "a[href],button,input,select,textarea,[tabindex]";

function stops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      !el.hasAttribute("disabled") &&
      el.tabIndex >= 0 &&
      // getClientRects() is empty for a display:none or detached element, and —
      // unlike offsetParent — stays truthful inside the position:fixed overlays
      // these dialogs are built from.
      el.getClientRects().length > 0,
  );
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const root = ref.current;
      if (!root) return;
      // A sheet opened over this dialog — and rendered inside it — owns the ring
      // while it is up, including at this dialog's own boundary.
      const others = live.map((r) => r.current).filter((el): el is HTMLElement => el !== null);
      if (!trapHolds(root, others, (outer, inner) => outer.contains(inner))) return;
      const items = stops(root);
      const active = document.activeElement;
      const current = active instanceof HTMLElement && root.contains(active) ? active : null;
      const target = nextTrapStop(items, current, e.shiftKey);
      if (target) {
        e.preventDefault();
        target.focus();
      } else if (items.length === 0) {
        // A dialog with nothing to focus still must not hand the ring to the
        // screen behind it.
        e.preventDefault();
      }
    };
    live.push(ref);
    document.addEventListener("keydown", onKey);
    return () => {
      const i = live.indexOf(ref);
      if (i !== -1) live.splice(i, 1);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref]);
}

/**
 * The whole of what a modal dialog owes the keyboard, in one call.
 *
 * A trap on its own is only the middle third. Focus has to move IN when the
 * dialog opens — otherwise the ring is still on the control that opened it,
 * behind an opaque scrim, and the first Tab walks the screen underneath — and it
 * has to go BACK to that control on close, or the next Tab starts from the top
 * of the document instead of where the person was. Both halves were written out
 * by hand in the two dialogs that had them and missing from every other one, so
 * they live here now.
 *
 * `first` is the control to open on (the ✕ / Back button, usually — never a
 * destructive one). Without it focus lands on whatever the browser would tab to
 * first inside the dialog.
 */
export function useModalDialog(
  root: RefObject<HTMLElement | null>,
  first?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = first?.current ?? (root.current ? stops(root.current)[0] : null);
    target?.focus();
    // The opener may itself be gone by the time this unmounts (a dialog that
    // replaces the screen behind it); focus() on a detached node is a no-op.
    return () => prev?.focus();
  }, [root, first]);
  useFocusTrap(root);
}
