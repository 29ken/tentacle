/**
 * How much of the reader the software keyboard is covering, and why the sheet must not move.
 *
 * THE BUG THIS EXISTS FOR. The reader is a `position: fixed; inset: 0` overlay portaled onto
 * `document.body`, with the Library screen still mounted in `#root` underneath it. Tapping the
 * text tool mounts an `<input autoFocus>`, iOS raises the keyboard, and WKWebView "helpfully"
 * scrolls its own scroll view up to reveal the focused field. A fixed element is pinned to the
 * VIEWPORT, not the document — so when WebKit shifts the viewport, the whole reader rides up with
 * it and the Library page shows through underneath. That is exactly what the user saw: "the sheet
 * music shifts up and I can see the screen beneath".
 *
 * `document.body.style.overflow = "hidden"` (which the reader already sets) does not stop this.
 * It constrains the DOCUMENT's scroll, and this is the WebView's keyboard-avoidance scroll — a
 * different mechanism, applied whether or not the page is scrollable.
 *
 * THE FIX IS TWO HALVES, and both are needed:
 *
 *   1. Take away the REASON to scroll. WebKit only shifts the view when the focused field would
 *      be under the keyboard. `visualViewport` reports exactly how much room the keyboard took, so
 *      the text panel is lifted by that much and is already visible — nothing to reveal, nothing
 *      to scroll. This is the half that makes the panel usable.
 *   2. Undo the shift if it happens anyway. WebKit decides before layout settles, and on a short
 *      screen or a fast tap it can scroll first and ask questions later. Pinning the window back
 *      to 0 on every scroll while the field is focused makes any such shift a frame long instead
 *      of permanent. This is the half that guarantees the sheet stays put.
 *
 * The arithmetic lives here, separate from the component, because it is the only part that can be
 * tested — this project has no jsdom, and there is no way to synthesise an iOS keyboard at all.
 */

/** The subset of `VisualViewport` this needs. Narrow so a test can hand it a plain object. */
export interface ViewportLike {
  /** Height of the part of the layout viewport actually visible — shrinks when the keyboard opens. */
  height: number;
  /** How far the visual viewport is offset down from the layout viewport (pinch/scroll state). */
  offsetTop: number;
}

/**
 * Pixels of the window's bottom that the keyboard (or any other UA panel) is covering.
 *
 * `innerHeight - (visualViewport.height + offsetTop)` is the gap below the visible region. It
 * is deliberately NOT `innerHeight - visualViewport.height`: when the user has already scrolled
 * the visual viewport (or WebKit shifted it, which is the very failure being corrected here),
 * `offsetTop` accounts for the part that moved off the top, and ignoring it double-counts the
 * inset and lifts the panel into the middle of the screen.
 *
 * Clamped at 0, so a keyboard-less desktop browser — where the visual viewport matches the window
 * and this is 0 or slightly negative — contributes nothing.
 */
export const keyboardInset = (vv: ViewportLike | null, innerHeight: number): number => {
  if (!vv) return 0;
  return Math.max(0, Math.round(innerHeight - (vv.height + vv.offsetTop)));
};

/**
 * Is this inset big enough to be a KEYBOARD, as opposed to viewport noise?
 *
 * Safari's collapsing URL bar, rubber-band overscroll and rounding all move the visual viewport by
 * a few dozen px. Treating those as a keyboard would jitter the text panel up and down while the
 * user types. No software keyboard is anywhere near this short, so the threshold separates them
 * cleanly without needing to know which platform is underneath.
 */
export const KEYBOARD_MIN_PX = 120;

/**
 * How long to keep pinning the document scroll after the text field closes.
 *
 * iOS animates the keyboard out over roughly a quarter second, and a keyboard-avoidance scroll
 * landing during that window has no field left to justify it — but would still leave the fixed
 * reader offset, showing the screen underneath. Covering the dismissal costs nothing: the pin is
 * a no-op whenever the document is already at 0, which it is for the whole reading session.
 */
export const KEYBOARD_DISMISS_MS = 400;

/** The inset to actually apply: the measured one, or 0 if it is too small to be a keyboard. */
export const appliedKeyboardInset = (vv: ViewportLike | null, innerHeight: number): number => {
  const raw = keyboardInset(vv, innerHeight);
  return raw >= KEYBOARD_MIN_PX ? raw : 0;
};
