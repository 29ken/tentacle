/**
 * What Android's Back button does, screen by screen.
 *
 * The failure this exists for is not a wrong destination — it is silence.
 * Capacitor's App plugin consumes the press whether or not the app listens, so
 * with nothing registered Back does nothing anywhere: no screen pops, and at the
 * tab root the activity does not finish either, so the app cannot even be left.
 * The two properties worth pinning are therefore "the topmost open thing closes"
 * and "when nothing is open, the press leaves the app".
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { exitApp } = vi.hoisted(() => ({ exitApp: vi.fn() }));
vi.mock("@capacitor/app", () => ({ App: { exitApp, addListener: () => Promise.resolve() } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));

import { claimBack, pressBack, releaseBack, type BackClaim } from "./hardwareBack.ts";

const open: BackClaim[] = [];

/** A screen going up: claims register deepest-last, like the views they belong to. */
function mount(fn: (() => void) | null): BackClaim {
  const claim: BackClaim = { fn };
  claimBack(claim);
  open.push(claim);
  return claim;
}

beforeEach(() => exitApp.mockClear());
afterEach(() => {
  for (const c of open.splice(0)) releaseBack(c);
});

describe("a press", () => {
  it("leaves the app when there is nothing left to close", () => {
    // The tab root. Swallowing this is the plugin's own default and it traps the
    // user inside the app with only the Home key as a way out.
    mount(null);
    pressBack();
    expect(exitApp).toHaveBeenCalledTimes(1);
  });

  it("closes the topmost thing, and only that", () => {
    const shell = vi.fn();
    const dialog = vi.fn();
    mount(shell);
    mount(dialog);

    pressBack();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it("falls back down the stack as screens close", () => {
    const shell = vi.fn();
    mount(shell);
    const dialog = mount(vi.fn());

    releaseBack(dialog);
    pressBack();
    expect(shell).toHaveBeenCalledTimes(1);
  });

  it("passes through a screen that has nowhere to go back to", () => {
    // The app shell registers `null` on a root tab rather than unregistering, so
    // a dialog mounted UNDER it in registration order must still get the press.
    const dialog = vi.fn();
    mount(dialog);
    mount(null);

    pressBack();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(exitApp).not.toHaveBeenCalled();
  });
});

describe("the app shell", () => {
  it("registers what Back means", () => {
    // No component harness here, so the wiring itself is a scan: without this
    // call nothing is ever registered and every case above is unreachable.
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(app).toMatch(/useBackButton\(/);
  });

  it("never offers to close the app on iOS", () => {
    // exitApp on iOS is a crash as far as Apple is concerned, and there is no
    // back button there to reach it with in any case.
    const src = readFileSync(new URL("./hardwareBack.ts", import.meta.url), "utf8");
    expect(src).toMatch(/getPlatform\(\) !== "android"/);
  });
});
