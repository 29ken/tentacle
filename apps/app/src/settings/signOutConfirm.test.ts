/**
 * The sign-out gate, at the module level: the component has no DOM harness, so
 * the decision it makes — ask, or just sign out — is held here, and a source
 * scan holds that the component actually asks it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pending = vi.fn<() => number>();
vi.mock("../state/lessons.ts", () => ({ pendingLessonRecordings: () => pending() }));

import { signOutNeedsLessonConfirm } from "./signOutConfirm.ts";

describe("signOutNeedsLessonConfirm", () => {
  beforeEach(() => pending.mockReset());

  it("asks while a recording is still waiting to be transcribed", () => {
    pending.mockReturnValue(1);
    expect(signOutNeedsLessonConfirm()).toBe(true);
    expect(pending).toHaveBeenCalledTimes(1);
  });

  it("stays out of the way when nothing is pending", () => {
    pending.mockReturnValue(0);
    expect(signOutNeedsLessonConfirm()).toBe(false);
  });

  it("is a count, not a flag: any number of recordings asks once", () => {
    // The store has one pending slot today; if it grows into a list the caller's
    // copy must not have to change.
    expect(signOutNeedsLessonConfirm(3)).toBe(true);
    expect(signOutNeedsLessonConfirm(0)).toBe(false);
    expect(pending).not.toHaveBeenCalled();
  });
});

describe("the Settings sign-out goes through the gate", () => {
  const view = readFileSync(fileURLToPath(new URL("./SettingsView.tsx", import.meta.url)), "utf8");

  it("asks before signing out, and offers both answers", () => {
    expect(view).toMatch(/\bsignOutNeedsLessonConfirm\(\)/);
    // The two answers, in the words the dictionaries carry.
    expect(view).toContain("Finish it first");
    expect(view).toContain("Sign out anyway");
    expect(view).toContain("An unfinished lesson recording will be deleted — finish it first?");
  });
});
