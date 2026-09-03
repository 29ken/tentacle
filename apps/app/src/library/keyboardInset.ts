/**
 * Where the text-note composer goes so the software keyboard never moves the sheet, and why.
 *
 * THE BUG THIS EXISTS FOR. Both readers are a `position: fixed; inset: 0` overlay portaled onto
 * `document.body`, with the Library screen still mounted in `#root` underneath. Tapping the text
 * tool mounts an `<input autoFocus>`, iOS raises the keyboard, and WKWebView "helpfully" reveals
 * the focused field by scrolling its own view up. A fixed element is pinned to the VIEWPORT, not
 * the document — so the whole reader rides up with it and the app shows through underneath. That
 * is what the user saw: "the sheet music instantly teleports up, you can see a blue screen for a
 * bit, and then it slides back down, there's a bounce."
 *
 * WHY THE FIRST FIX ONLY HALF-WORKED — and it is worth writing down, because the failure looks
 * like the fix working slowly rather than not working:
 *
 *   - The panel was docked ABOVE THE BOTTOM EDGE, i.e. in exactly the strip the keyboard lands on,
 *     and was lifted clear only once `visualViewport` REPORTED the keyboard. That report arrives
 *     after the keyboard is already up — and WebKit decides whether to scroll at FOCUS time, long
 *     before. So the sequence was always: jump up (app visible underneath), a beat, then WebKit
 *     animating back down once the lifted panel was no longer covered. The bounce IS the
 *     correction; the measurement was never going to be early enough to prevent it.
 *   - The `window.scrollTo` pin could not save it either. The reader sets `body { overflow:
 *     hidden }`, which propagates to the viewport, so the document is not scrollable and
 *     `window.scrollY` never leaves 0. WebKit does this reveal by shifting the VISUAL viewport
 *     instead, which no amount of `scrollTo` undoes. The pin is kept — it costs one comparison per
 *     scroll event and it does catch the case where the document IS scrollable — but it is a
 *     backstop, not the fix.
 *
 * THE FIX IS TO REMOVE THE REASON TO SCROLL, BEFORE THE FIELD IS EVER FOCUSED. The composer docks
 * under the reader's TOP BAR, at the opposite end of the screen from the keyboard. It is already
 * in its final place when React mounts it, so `autoFocus` hands WebKit a field that is plainly
 * visible: nothing to reveal, nothing to scroll, on any keyboard of any height. No measurement,
 * no race, no correction to animate — which is why the bounce goes away rather than getting
 * faster.
 *
 * The measurement below is what remains: a guard for a screen so short (a phone in landscape with
 * a tall keyboard) that even the top slot would be covered, where the composer gives up the gap
 * under the top bar and tucks against the very top edge. The arithmetic lives here, separate from
 * the components, because it is the only part that can be tested — this project has no jsdom, and
 * there is no way to synthesise an iOS keyboard at all.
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
 * the visual viewport (or WebKit shifted it, which is the very failure being guarded against
 * here), `offsetTop` accounts for the part that moved off the top, and ignoring it double-counts
 * the inset.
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
 * a few dozen px. Treating those as a keyboard would jitter the composer while the user types. No
 * software keyboard is anywhere near this short, so the threshold separates them cleanly without
 * needing to know which platform is underneath.
 */
export const KEYBOARD_MIN_PX = 120;

/**
 * How long to keep pinning the document scroll after the text field closes.
 *
 * iOS animates the keyboard out over roughly a quarter second, and a keyboard-avoidance scroll
 * landing during that window has no field left to justify it — but would still leave the fixed
 * reader offset. Covering the dismissal costs nothing: the pin is a no-op whenever the document is
 * already at 0, which it is for the whole reading session.
 */
export const KEYBOARD_DISMISS_MS = 400;

/** The inset to actually apply: the measured one, or 0 if it is too small to be a keyboard. */
export const appliedKeyboardInset = (vv: ViewportLike | null, innerHeight: number): number => {
  const raw = keyboardInset(vv, innerHeight);
  return raw >= KEYBOARD_MIN_PX ? raw : 0;
};

/**
 * The composer's resting top offset, measured from below the safe-area inset.
 *
 * Both readers' top bars are the same height — `env(safe-area-inset-top) + 8px` of padding, a
 * 48px touch target, 8px under it — so 64px clears the bar and 72px leaves an 8px gap beneath it.
 */
export const TEXT_PANEL_TOP_PX = 72;

/**
 * How much room the composer itself needs below that offset: a 44px field inside 8px of padding,
 * plus a little air. Only ever compared against, never used to size anything — the panel is laid
 * out by its contents.
 */
export const TEXT_PANEL_HEIGHT_PX = 68;

/**
 * How far down the composer sits — `TEXT_PANEL_TOP_PX`, or hard against the top edge when the
 * keyboard leaves too little room for the gap under the bar.
 *
 * The normal answer does not depend on the measurement at all, which is the whole point: the panel
 * is in its final place at mount, before focus, so WebKit never has cause to scroll the reader.
 * The short-screen branch is the one case where a keyboard can reach that high — a phone in
 * landscape is barely 320-430px tall and its keyboard takes most of it — and there the 64px of the
 * top bar is the only slack left to give up. It is a correction rather than a prevention (the
 * measurement still arrives after the keyboard), so it is deliberately the exception, not the rule.
 */
export const textPanelTop = (vv: ViewportLike | null, innerHeight: number): number => {
  const room = innerHeight - appliedKeyboardInset(vv, innerHeight);
  return room >= TEXT_PANEL_TOP_PX + TEXT_PANEL_HEIGHT_PX ? TEXT_PANEL_TOP_PX : 0;
};
