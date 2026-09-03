import { describe, expect, it } from "vitest";
import {
  KEYBOARD_MIN_PX,
  TEXT_PANEL_TOP_PX,
  appliedKeyboardInset,
  keyboardInset,
  textPanelTop,
} from "./keyboardInset.ts";

/** An 11" iPad in portrait, roughly. */
const WINDOW_H = 1180;
/** What iPadOS leaves visible with the software keyboard up. */
const KEYBOARD_H = 400;

describe("keyboardInset", () => {
  it("measures the keyboard as the gap below the visible region", () => {
    const vv = { height: WINDOW_H - KEYBOARD_H, offsetTop: 0 };
    expect(keyboardInset(vv, WINDOW_H)).toBe(KEYBOARD_H);
  });

  it("is 0 with no keyboard up", () => {
    expect(keyboardInset({ height: WINDOW_H, offsetTop: 0 }, WINDOW_H)).toBe(0);
  });

  it("counts offsetTop, so a viewport WebKit already shifted is not double-counted", () => {
    // This is the failure state itself: WebKit scrolled the visual viewport up by 200px to reveal
    // the field. Ignoring offsetTop would report a 600px keyboard and throw the panel mid-screen.
    const vv = { height: WINDOW_H - KEYBOARD_H, offsetTop: 200 };
    expect(keyboardInset(vv, WINDOW_H)).toBe(KEYBOARD_H - 200);
  });

  it("never goes negative on a desktop browser", () => {
    expect(keyboardInset({ height: WINDOW_H + 8, offsetTop: 0 }, WINDOW_H)).toBe(0);
  });

  it("is 0 where there is no visualViewport at all", () => {
    expect(keyboardInset(null, WINDOW_H)).toBe(0);
  });
});

describe("appliedKeyboardInset", () => {
  it("applies a real keyboard", () => {
    expect(appliedKeyboardInset({ height: WINDOW_H - KEYBOARD_H, offsetTop: 0 }, WINDOW_H)).toBe(
      KEYBOARD_H,
    );
  });

  it("ignores a URL-bar-sized shift, so the panel does not jitter while typing", () => {
    const noise = KEYBOARD_MIN_PX - 1;
    expect(appliedKeyboardInset({ height: WINDOW_H - noise, offsetTop: 0 }, WINDOW_H)).toBe(0);
  });

  it("takes the threshold itself as a keyboard", () => {
    expect(
      appliedKeyboardInset({ height: WINDOW_H - KEYBOARD_MIN_PX, offsetTop: 0 }, WINDOW_H),
    ).toBe(KEYBOARD_MIN_PX);
  });
});

describe("textPanelTop", () => {
  it("sits under the top bar with no keyboard up — the placement WebKit is handed at focus", () => {
    expect(textPanelTop({ height: WINDOW_H, offsetTop: 0 }, WINDOW_H)).toBe(TEXT_PANEL_TOP_PX);
  });

  it("does not move for a keyboard, because it was never in the keyboard's way", () => {
    // The whole fix: the answer with a 400px keyboard up is the SAME answer as without one, so
    // there is no correction for WebKit to animate and no jump to correct in the first place.
    const vv = { height: WINDOW_H - KEYBOARD_H, offsetTop: 0 };
    expect(textPanelTop(vv, WINDOW_H)).toBe(textPanelTop({ height: WINDOW_H, offsetTop: 0 }, WINDOW_H));
  });

  it("gives up the gap under the bar on a screen too short to hold both", () => {
    // A phone in landscape: ~390px tall with a keyboard taking most of it. 260px of keyboard
    // leaves 130 — less than 72 + 68 — so the composer tucks against the very top edge.
    expect(textPanelTop({ height: 390 - 260, offsetTop: 0 }, 390)).toBe(0);
  });

  it("keeps the gap when the short screen still has room for it", () => {
    // 200px of keyboard on the same phone leaves 190, which clears 72 + 68.
    expect(textPanelTop({ height: 390 - 200, offsetTop: 0 }, 390)).toBe(TEXT_PANEL_TOP_PX);
  });

  it("ignores viewport noise, so the composer does not hop while typing", () => {
    const noise = KEYBOARD_MIN_PX - 1;
    expect(textPanelTop({ height: 390 - noise, offsetTop: 0 }, 390)).toBe(TEXT_PANEL_TOP_PX);
  });

  it("is the resting offset where there is no visualViewport at all", () => {
    expect(textPanelTop(null, WINDOW_H)).toBe(TEXT_PANEL_TOP_PX);
  });
});
