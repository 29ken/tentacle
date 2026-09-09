/**
 * Take the document's scroll away while a full-screen sheet is up — and give
 * back exactly what was there before.
 *
 * The document behind these sheets is a page-flow screen, still scrolled and
 * still scrollable, and iOS carries `position: fixed` layers along when it
 * rubber-bands: a drag that reaches the page under a sheet slides the sheet off
 * its own edges. `overscroll-behavior: contain` stops the travel; this is the
 * half that cannot be flicked past.
 *
 * Counted rather than saved per sheet. Written out by hand — save
 * `body.style.overflow` on mount, write it back on unmount — it is right until
 * two sheets overlap: the second saves the "hidden" the first wrote, and if the
 * first is the one that unmounts last it restores that, leaving the whole
 * document locked with nothing on screen to explain it until the app reloads.
 * The first lock saves the real value; only the last release puts it back.
 */
let depth = 0;
let saved = "";

/** Lock it. Call the returned function to release this hold (idempotent, so a
 *  double-invoked effect cleanup cannot unbalance the count). */
export function lockBodyScroll(): () => void {
  if (typeof document === "undefined") return () => {};
  if (depth === 0) saved = document.body.style.overflow;
  depth++;
  document.body.style.overflow = "hidden";
  let released = false;
  return () => {
    if (released) return;
    released = true;
    depth--;
    if (depth === 0) document.body.style.overflow = saved;
  };
}
