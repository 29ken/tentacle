import { describe, expect, it } from "vitest";
import {
  KEYBOARD_MIN_PX,
  appliedKeyboardInset,
  keyboardInset,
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
