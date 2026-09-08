/**
 * The tab bar's slide-to-pick gesture leaves one flag behind it, and the flag
 * eats a tap.
 *
 * Releasing a scrub arms `suppressClickUntil` so the click a touch sequence
 * synthesizes on the element it started from cannot re-select a tab. The arming
 * runs from `touchcancel` as well as `touchend` — a scrub interrupted by a system
 * gesture, a call banner or a scroll takeover — and that path produces no click
 * at all. Armed as a bare flag with nothing to clear it, it survived to swallow
 * the next genuine tab tap: the tap does nothing, the tab does not change, and a
 * second tap works, which reads as a dropped touch rather than as anything a
 * person could learn from.
 *
 * The gesture lives in native touch listeners inside an effect and there is no
 * component harness in this project, so the guard is a scan of the source — the
 * same shape as community/pullToRefresh.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(new URL("./BottomNav.tsx", import.meta.url), "utf8");

/** The body of an arrow function declared as `const <name> = (…) => {`. */
function body(name: string): string {
  const at = SRC.indexOf(`const ${name} = (`);
  expect(at, `${name} is gone`).toBeGreaterThan(-1);
  const open = SRC.indexOf("{", SRC.indexOf("=>", at));
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}" && --depth === 0) return SRC.slice(open, i);
  }
  throw new Error(`${name} never closes`);
}

describe("the scrub's click suppression", () => {
  it("cannot outlive the gesture that armed it", () => {
    // Two ways out, because the click may never come: a new touch clears it, and
    // failing that it expires on its own.
    expect(body("start")).toMatch(/suppressClickUntil = 0/);
    expect(body("end")).toMatch(/Date\.now\(\) \+ CLICK_GRACE_MS/);
  });

  it("is cleared by a new tap, not by a second finger on the same one", () => {
    // The clearing has to sit AFTER the multi-touch guard. Before it, a finger
    // landing between the scrub's release and the click it synthesizes disarms
    // the suppressor and lets that click re-select a tab.
    const start = body("start");
    expect(start.indexOf("suppressClickUntil = 0")).toBeGreaterThan(
      start.indexOf("e.touches.length !== 1"),
    );
  });

  it("is still armed on release, and still consumed by the click itself", () => {
    expect(body("end")).toMatch(/suppressClickUntil = Date\.now\(\)/);
    expect(body("onClickCapture")).toMatch(/Date\.now\(\) < suppressClickUntil/);
    expect(body("onClickCapture")).toMatch(/suppressClickUntil = 0/);
  });

  it("is armed from a cancelled scrub too — which is the path that leaks", () => {
    expect(SRC).toMatch(/addEventListener\("touchcancel", end/);
  });
});
