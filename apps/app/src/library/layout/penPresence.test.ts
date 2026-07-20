import { beforeEach, describe, expect, it } from "vitest";
import { notePenPointer, penModeNow, usePenPresence } from "./penPresence.ts";

const reset = () => usePenPresence.setState({ seen: false, penMode: false });

describe("the Pencil latch", () => {
  beforeEach(reset);

  it("starts with no Pencil and no Pencil mode", () => {
    expect(usePenPresence.getState().seen).toBe(false);
    expect(penModeNow()).toBe(false);
  });

  it("arms Pencil mode on the first pen pointer — the half that IS detectable", () => {
    notePenPointer("pen");
    expect(usePenPresence.getState().seen).toBe(true);
    expect(penModeNow()).toBe(true);
  });

  it("ignores a finger and a mouse", () => {
    notePenPointer("touch");
    notePenPointer("mouse");
    notePenPointer(undefined);
    expect(usePenPresence.getState().seen).toBe(false);
    expect(penModeNow()).toBe(false);
  });
});

describe("turning the Pencil off — the half no API reports", () => {
  beforeEach(reset);

  it("lets the user hand drawing back to the finger", () => {
    notePenPointer("pen");
    usePenPresence.getState().setPenMode(false);
    expect(penModeNow()).toBe(false);
    // `seen` is unchanged, so the toggle itself stays on screen to be turned back on.
    expect(usePenPresence.getState().seen).toBe(true);
  });

  it("STAYS off when the Pencil is merely seen again — the regression that matters", () => {
    // A Pencil resting beside an M-series iPad emits hover pointers with no contact. Re-arming on
    // those would silently take finger-drawing away again moments after the user asked for it,
    // which is the lockout this whole split exists to end.
    notePenPointer("pen");
    usePenPresence.getState().setPenMode(false);
    notePenPointer("pen");
    notePenPointer("pen");
    expect(penModeNow()).toBe(false);
  });

  it("can be turned back on by the user", () => {
    notePenPointer("pen");
    usePenPresence.getState().setPenMode(false);
    usePenPresence.getState().setPenMode(true);
    expect(penModeNow()).toBe(true);
  });
});

describe("subscriber churn", () => {
  beforeEach(reset);

  it("does not notify on repeat pen events, so a hover stream costs no renders", () => {
    let notifications = 0;
    const stop = usePenPresence.subscribe(() => {
      notifications += 1;
    });
    notePenPointer("pen"); // the one real transition
    notePenPointer("pen");
    notePenPointer("pen");
    stop();
    expect(notifications).toBe(1);
  });

  it("does not notify when setting the mode it is already in", () => {
    notePenPointer("pen");
    let notifications = 0;
    const stop = usePenPresence.subscribe(() => {
      notifications += 1;
    });
    usePenPresence.getState().setPenMode(true);
    stop();
    expect(notifications).toBe(0);
  });
});
