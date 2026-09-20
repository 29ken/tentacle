/**
 * Every pick-one group in Settings goes through the shared control.
 *
 * ui/a11y.test.ts holds the app-wide ceiling on hand-rolled radiogroups; this is
 * the section's own floor. A `role="radio"` written on a <button> here promises
 * arrow-key navigation that nothing delivers, and the shared control
 * (ui/Segmented.tsx) is the only thing that keeps that promise — so once every
 * group on this screen is a <Segmented>, none may quietly come back by hand.
 * Scanned out of the source, since there is no DOM harness to press keys in.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const view = readFileSync(fileURLToPath(new URL("./SettingsView.tsx", import.meta.url)), "utf8");

describe("SettingsView's segmented controls", () => {
  it("write no radio or radiogroup role by hand", () => {
    const hand = view
      .split("\n")
      .map((line, i) => (/role=\{?["'](radio|radiogroup)["']\}?/.test(line) ? `${i + 1}: ${line.trim()}` : null))
      .filter((l): l is string => l !== null);
    expect(hand).toEqual([]);
  });

  it("go through the shared control instead", () => {
    // Appearance, UI style, widget style, studio layout, text size, studio shield.
    expect(view.match(/<Segmented\b/g)?.length ?? 0).toBe(6);
  });
});
