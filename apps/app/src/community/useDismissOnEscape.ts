import { useEffect } from "react";

/**
 * Close a dialog on Escape.
 *
 * The classroom's overlays are portalled `<div>`s with an onClick and nothing
 * else, so a teacher on an iPad keyboard — or anyone on VoiceOver or Switch
 * Control — had no way out of them but a pointer. The enlarged class code was
 * the worst of it: no button, nothing focusable, one full-screen div.
 *
 * `onClose` is read through the listener, so it needn't be memoized by the
 * caller; the effect re-binds when it changes.
 */
export function useDismissOnEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}
