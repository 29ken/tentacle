/**
 * The two studio takeovers that live at the app root — BreakScreen and
 * StudioSummary — and what Android Back does while they are NOT on screen.
 *
 * Both are mounted for the life of the app and render null nearly all of the
 * time. `useBackButton` ranks claims by first render, parent-before-child, and
 * the press goes to the deepest claim that has an action — so a claim these two
 * hold unconditionally out-ranks the shell's on every screen, and Back becomes a
 * silent no-op app-wide: a pushed Settings never pops, the Home root never
 * leaves. The claim has to be `null` while the takeover is hidden.
 *
 * There is no component harness here, so the wiring is pinned by scanning the
 * source (as ui/hardwareBack.test.ts does for the shell), and the fall-through
 * itself is exercised against the real claim table.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/app", () => ({ App: { exitApp: vi.fn(), addListener: () => Promise.resolve() } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));

import { claimBack, pressBack, releaseBack, type BackClaim } from "../ui/hardwareBack.ts";

const BREAK = readFileSync(new URL("./BreakScreen.tsx", import.meta.url), "utf8");
const SUMMARY = readFileSync(new URL("./StudioSummary.tsx", import.meta.url), "utf8");

const open: BackClaim[] = [];
function mount(fn: (() => void) | null, order: number): BackClaim {
  const claim: BackClaim = { fn, order };
  claimBack(claim);
  open.push(claim);
  return claim;
}
afterEach(() => {
  for (const c of open.splice(0)) releaseBack(c);
});

describe("the root-mounted takeovers", () => {
  it("claim Back only while they are on screen", () => {
    // A bare `useBackButton(resume)` / `useBackButton(dismiss)` is exactly the
    // regression: a permanent claim from a component that is rendering null.
    expect(BREAK).toMatch(/useBackButton\(visible \? resume : null\)/);
    expect(BREAK).not.toMatch(/useBackButton\(resume\)/);
    expect(SUMMARY).toMatch(/useBackButton\(summary \? dismiss : null\)/);
    expect(SUMMARY).not.toMatch(/useBackButton\(dismiss\)/);
  });

  it("decide visibility before claiming, so the claim can be gated on it", () => {
    // `visible` has to exist by the time the hook runs; a claim made above the
    // line that computes it would have nothing to gate on.
    expect(BREAK.indexOf("const visible =")).toBeGreaterThan(-1);
    expect(BREAK.indexOf("const visible =")).toBeLessThan(BREAK.indexOf("useBackButton(visible"));
  });

  it("let the press fall through to the shell while hidden", () => {
    // Shell first (order 1), then the two takeovers rendered inside it, both
    // hidden. The press has to reach the shell — the only claim with an action.
    const shell = vi.fn();
    mount(shell, 1);
    mount(null, 2); // BreakScreen, hidden
    mount(null, 3); // StudioSummary, hidden
    pressBack();
    expect(shell).toHaveBeenCalledTimes(1);
  });

  it("hand the press to the break takeover when it is the one showing", () => {
    // The summary renders after the break screen, so it carries the bigger
    // order; while it is hidden its claim must not shadow the break screen's.
    const shell = vi.fn();
    const resume = vi.fn();
    mount(shell, 1);
    mount(resume, 2); // BreakScreen, up
    mount(null, 3); // StudioSummary, hidden
    pressBack();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
  });
});
