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
import { nextTrapStop } from "./focusTrap.ts";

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
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ref]);
}
