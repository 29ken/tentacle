/**
 * What arms the skill-stats wipe.
 *
 * DELETE /student/data erases the whole server-side student model — estimates,
 * hypotheses, recommendations, the append-only session log — with no undo and
 * nothing local to rebuild from. The control is labelled "(testing)" but ships to
 * every signed-in player in the Account tab they land on, so the gate in front of
 * it has to be the typed one Settings' account deletion uses, not two taps.
 *
 * There is no component harness here, so this covers the predicate the confirm
 * button is disabled on rather than the rendered button itself.
 */
import { describe, expect, it } from "vitest";

import { wipeArmed } from "./YourSkillsCard.tsx";

describe("wipeArmed", () => {
  it("stays disarmed until the word is typed", () => {
    expect(wipeArmed("")).toBe(false);
    expect(wipeArmed("res")).toBe(false);
    expect(wipeArmed("wipe")).toBe(false);
    expect(wipeArmed("reset skill stats")).toBe(false);
  });

  it("arms on the word, however it was typed", () => {
    // The gate is there to make the tap deliberate, not to test typing — and a
    // phone's autocapitalisation should not be the thing that blocks it.
    expect(wipeArmed("RESET")).toBe(true);
    expect(wipeArmed("reset")).toBe(true);
    expect(wipeArmed("  Reset ")).toBe(true);
  });
});
