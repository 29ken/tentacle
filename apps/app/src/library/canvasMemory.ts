/**
 * Handing a discarded canvas's backing store back to the system, NOW.
 *
 * THE CRASH THIS FIXES. On iOS a canvas that is merely detached from the document keeps its
 * full backing store until the JavaScript GC gets round to it — and in WKWebView that is far
 * later than the jetsam killer, which counts the memory immediately. Repeated zoom cycles on
 * one page churn through canvases (each pinch cancels the in-flight renders, each release
 * shrinks a page to a placeholder), so a reader who zoomed in and out a few times and then
 * turned the page had ~15 orphaned ~20MB canvases still charged against the tab. Setting both
 * dimensions to 0 frees the buffer synchronously; it is the documented way to do this and the
 * only lever a web page has.
 *
 * This lives in its own module because the page READER and the page TURN both create and drop
 * full-resolution canvases, and the turn cannot import from the reader (the reader imports the
 * turn — see reader/pageFlip). One copy of the rule, one place to read why it exists.
 */

/**
 * Free one canvas's pixels.
 *
 * Safe only once the canvas is out of the document (or was never in it) and nothing else holds
 * it: this is destructive, and a canvas that is still on screen would go blank. The one hazard
 * it creates — encoding a canvas that has since been zeroed — is guarded at the encode sites
 * with `isConnected`.
 */
export const discardCanvas = (c: HTMLCanvasElement | null | undefined): void => {
  if (!c) return;
  c.width = 0;
  c.height = 0;
};

/**
 * Free every canvas under a node, just before that node is detached.
 *
 * The caller is asserting the whole subtree is theirs to destroy. Handing it a node that still
 * holds pages the reader is showing would blank them, so callers pass a container they own
 * outright — a page-turn's layer of clones, a wrapper already removed from the document.
 */
export const discardCanvasesIn = (node: Element | null | undefined): void => {
  if (!node) return;
  node.querySelectorAll("canvas").forEach((c) => discardCanvas(c as HTMLCanvasElement));
};
