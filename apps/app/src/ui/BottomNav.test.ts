/**
 * The tab bar's slide-to-pick gesture leaves one flag behind it, and the flag
 * eats a tap.
 *
 * Releasing a scrub arms `suppressNextClick` so the click a touch sequence
 * synthesizes on the element it started from cannot re-select a tab. The arming
 * runs from `touchcancel` as well as `touchend` — a scrub interrupted by a system
 * gesture, a call banner or a scroll takeover — and that path produces no click
 * at all. Nothing else clears the flag, so it survives to swallow the next
 * genuine tab tap: the tap does nothing, the tab does not change, and a second
 * tap works, which reads as a dropped touch rather than as anything a person
 * could learn from.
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
    // A new touch means the click it was armed for is never coming.
    expect(body("start")).toMatch(/suppressNextClick = false/);
  });

  it("is still armed on release, and still consumed by the click itself", () => {
    expect(body("end")).toMatch(/suppressNextClick = true/);
    expect(body("onClickCapture")).toMatch(/suppressNextClick = false/);
  });

  it("is armed from a cancelled scrub too — which is the path that leaks", () => {
    expect(SRC).toMatch(/addEventListener\("touchcancel", end/);
  });
});
