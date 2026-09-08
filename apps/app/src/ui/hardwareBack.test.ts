/**
 * What Android's Back button does, screen by screen.
 *
 * The failure this exists for is not a wrong destination — it is silence.
 * Capacitor's App plugin consumes the press whether or not the app listens, so
 * with nothing registered Back does nothing anywhere: no screen pops, and at the
 * tab root the activity does not finish either, so the app cannot even be left.
 * The properties worth pinning are therefore "the deepest open thing closes",
 * "when nothing is open, the press leaves the app" — and, because the app frame
 * is the only screen registering so far, "a press under a surface the frame
 * cannot see moves nothing at all".
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { exitApp } = vi.hoisted(() => ({ exitApp: vi.fn() }));
vi.mock("@capacitor/app", () => ({ App: { exitApp, addListener: () => Promise.resolve() } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));

import { claimBack, pressBack, releaseBack, shellBack, type BackClaim } from "./hardwareBack.ts";

const open: BackClaim[] = [];

/** A screen going up. `order` is taken in render, so a screen deeper in the tree
 *  (or opened later) carries a bigger one — see BackClaim; the array order these
 *  arrive in is the order EFFECTS run, which is the child's before its parent's. */
function mount(fn: (() => void) | null, order: number): BackClaim {
  const claim: BackClaim = { fn, order };
  claimBack(claim);
  open.push(claim);
  return claim;
}

const APP = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

/** The body of an arrow function declared as `const <name> = (…) => {`. */
function body(src: string, name: string): string {
  const at = src.indexOf(`const ${name} = (`);
  expect(at, `${name} is gone`).toBeGreaterThan(-1);
  const open_ = src.indexOf("{", src.indexOf("=>", at));
  let depth = 0;
  for (let i = open_; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open_, i);
  }
  throw new Error(`${name} never closes`);
}

beforeEach(() => exitApp.mockClear());
afterEach(() => {
  for (const c of open.splice(0)) releaseBack(c);
  vi.unstubAllGlobals();
});

describe("a press", () => {
  it("leaves the app when there is nothing left to close", () => {
    // The tab root. Swallowing this is the plugin's own default and it traps the
    // user inside the app with only the Home key as a way out.
    mount(null, 1);
    pressBack();
    expect(exitApp).toHaveBeenCalledTimes(1);
  });

  it("closes the deepest thing, and only that", () => {
    const shell = vi.fn();
    const dialog = vi.fn();
    mount(shell, 1);
    mount(dialog, 2);

    pressBack();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it("goes to the deepest screen even when it registered first", () => {
    // React runs a CHILD's effects BEFORE its parent's, so a dialog rendered in
    // the same commit as the shell registers ahead of it. Ranking by arrival
    // would hand that press to the shell — the wrong way round, and silent.
    const shell = vi.fn();
    const dialog = vi.fn();
    mount(dialog, 2);
    mount(shell, 1);

    pressBack();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
  });

  it("falls back down the stack as screens close", () => {
    const shell = vi.fn();
    mount(shell, 1);
    const dialog = mount(vi.fn(), 2);

    releaseBack(dialog);
    pressBack();
    expect(shell).toHaveBeenCalledTimes(1);
  });

  it("passes through a screen that has nowhere to go back to", () => {
    // The app shell registers `null` on a root tab rather than unregistering, so
    // a dialog under it must still get the press.
    const dialog = vi.fn();
    mount(dialog, 2);
    mount(null, 1);

    pressBack();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(exitApp).not.toHaveBeenCalled();
  });

  it("does not close the app under a dialog that claimed nothing", () => {
    // Every full-screen surface other sections portal over the frame — the
    // readers, the age gate, the break screen — registers no claim yet. Leaving
    // the app from under one would be the worst answer available.
    vi.stubGlobal("document", { querySelector: () => ({}) });
    mount(null, 1);
    pressBack();
    expect(exitApp).not.toHaveBeenCalled();
  });
});

describe("the app frame's own answer", () => {
  const shell = {
    tourOpen: false,
    welcomeOpen: false,
    sheetPrompt: false,
    covered: false,
    pushed: false,
    homeTab: true,
  };

  it("closes the first-run overlays in the order they are queued", () => {
    // The sheet-music prompt waits behind the tour; settling it from under the
    // tour would dismiss a card that is not on the screen yet.
    expect(shellBack({ ...shell, tourOpen: true, sheetPrompt: true })).toBe("tour");
    expect(shellBack({ ...shell, welcomeOpen: true, sheetPrompt: true })).toBe("welcome");
    expect(shellBack({ ...shell, sheetPrompt: true })).toBe("sheet-prefs");
  });

  it("pops a pushed screen, then the tab, then leaves", () => {
    expect(shellBack({ ...shell, pushed: true, homeTab: false })).toBe("pop");
    expect(shellBack({ ...shell, homeTab: false })).toBe("home");
    expect(shellBack(shell)).toBe("exit");
  });

  it("moves nothing under a surface it cannot see", () => {
    // A reader over the Library, the greeting, another section's prompt: the
    // frame would pop or switch tabs UNDERNEATH one, or quit the app from a
    // screen that is not on show. Back did nothing there before; it still does.
    expect(shellBack({ ...shell, covered: true, pushed: true, homeTab: false })).toBe("held");
    expect(shellBack({ ...shell, covered: true, homeTab: false })).toBe("held");
    expect(shellBack({ ...shell, covered: true })).toBe("held");
  });

  it("keeps the tour on the home tab, where its anchors are", () => {
    expect(shellBack({ ...shell, tourOpen: true, homeTab: false })).toBe("home");
  });
});

describe("the app shell", () => {
  it("registers what Back means", () => {
    // No component harness here, so the wiring itself is a scan: without this
    // call nothing is ever registered and every case above is unreachable.
    expect(APP).toMatch(/useBackButton\(/);
    expect(body(APP, "runBack")).toMatch(/dismissTour\(\)/);
    expect(body(APP, "runBack")).toMatch(/dismissWelcome\(\)/);
  });

  it("marks a first-run overlay seen when Back is what closed it", () => {
    // Back is an exit these never had: the tour and the Welcome each write a
    // seen flag from their own ✕/Skip, and both re-open from that flag — the
    // tour in the very next render (its auto-start effect watches `tourOpen`),
    // the Welcome on the next launch. A Back that only closed them would make
    // the tour impossible to leave and the join screen permanent.
    expect(body(APP, "dismissTour")).toMatch(/markTourSeen\(\)/);
    expect(body(APP, "dismissWelcome")).toMatch(/markWelcomeSeen\(\)/);
  });

  it("never offers to close the app on iOS", () => {
    // exitApp on iOS is a crash as far as Apple is concerned, and there is no
    // back button there to reach it with in any case.
    const src = readFileSync(new URL("./hardwareBack.ts", import.meta.url), "utf8");
    expect(src).toMatch(/getPlatform\(\) !== "android"/);
  });
});
