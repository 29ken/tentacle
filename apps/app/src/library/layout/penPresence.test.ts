import { beforeEach, describe, expect, it } from "vitest";
import {
  notePenPointer,
  penModeNow,
  penPresentNow,
  penSeenWithin,
  PEN_PRESENCE_WINDOW_MS,
  resetPenPresence,
  syncPenModeForOpen,
  usePenPresence,
} from "./penPresence.ts";

describe("the Pencil latch", () => {
  beforeEach(resetPenPresence);

  it("starts with no Pencil, no Pencil mode, and no recent presence", () => {
    expect(usePenPresence.getState().seen).toBe(false);
    expect(penModeNow()).toBe(false);
    expect(penPresentNow()).toBe(false);
  });

  it("latches `seen` and refreshes presence on a pen pointer — but does NOT touch penMode", () => {
    notePenPointer("pen");
    expect(usePenPresence.getState().seen).toBe(true);
    expect(penPresentNow()).toBe(true);
    // The whole point of the new model: a sighting never arms the finger-draw toggle. Which
    // pointer writes is decided when the tools OPEN, not by the pen merely being seen.
    expect(penModeNow()).toBe(false);
  });

  it("ignores a finger and a mouse", () => {
    notePenPointer("touch");
    notePenPointer("mouse");
    notePenPointer(undefined);
    expect(usePenPresence.getState().seen).toBe(false);
    expect(penPresentNow()).toBe(false);
    expect(penModeNow()).toBe(false);
  });
});

describe("recent-presence window — the only proxy for 'a Pencil is in hand'", () => {
  it("counts a pen seen inside the window and not one outside it", () => {
    const now = 1_000_000;
    expect(penSeenWithin(now, now)).toBe(true); // this instant
    expect(penSeenWithin(now - (PEN_PRESENCE_WINDOW_MS - 1), now)).toBe(true); // just inside
    expect(penSeenWithin(now - PEN_PRESENCE_WINDOW_MS, now)).toBe(true); // exactly at the edge
    expect(penSeenWithin(now - (PEN_PRESENCE_WINDOW_MS + 1), now)).toBe(false); // just outside
  });

  it("is never present when a pen has never been seen (lastAt 0)", () => {
    // 0 is the sentinel for 'never' — it must not read as 'seen a long time ago', which would make
    // a fresh launch open with the finger already demoted.
    expect(penSeenWithin(0, 10_000)).toBe(false);
    expect(penSeenWithin(0, 0)).toBe(false);
  });
});

describe("the finger-draw default is set only when the tools open", () => {
  beforeEach(resetPenPresence);

  it("demotes the finger to navigation when a Pencil is in hand at open", () => {
    notePenPointer("pen"); // Pencil just hovered/touched — present
    syncPenModeForOpen();
    expect(penModeNow()).toBe(true); // Draw-with-finger OFF: the Pencil writes, the finger navigates
  });

  it("lets the finger draw when no Pencil is in hand at open", () => {
    // A phone, or an iPad whose Pencil has not been near: nothing recent, so the finger writes.
    syncPenModeForOpen();
    expect(penModeNow()).toBe(false); // Draw-with-finger ON
  });
});

describe("the toggle is the user's once open — a sighting cannot move it", () => {
  beforeEach(resetPenPresence);

  it("STAYS where the user put it when the Pencil is merely seen again", () => {
    // A Pencil resting beside an M-series iPad emits hover pointers with no contact. Re-arming on
    // those would silently take finger-drawing away moments after the user asked for it — the
    // lockout this whole split exists to end.
    syncPenModeForOpen(); // opens finger-draw ON (no Pencil in hand)
    expect(penModeNow()).toBe(false);
    notePenPointer("pen");
    notePenPointer("pen");
    expect(penModeNow()).toBe(false); // unchanged by the sightings
  });

  it("can be flipped both ways by the user", () => {
    usePenPresence.getState().setPenMode(true);
    expect(penModeNow()).toBe(true);
    usePenPresence.getState().setPenMode(false);
    expect(penModeNow()).toBe(false);
  });
});

describe("subscriber churn", () => {
  beforeEach(resetPenPresence);

  it("notifies once across a hover stream, so a hovering Pencil costs no renders", () => {
    let notifications = 0;
    const stop = usePenPresence.subscribe(() => {
      notifications += 1;
    });
    notePenPointer("pen"); // the one real transition (seen: false → true)
    notePenPointer("pen");
    notePenPointer("pen");
    stop();
    expect(notifications).toBe(1);
  });

  it("does not notify when setting the mode it is already in", () => {
    let notifications = 0;
    const stop = usePenPresence.subscribe(() => {
      notifications += 1;
    });
    usePenPresence.getState().setPenMode(false); // already false
    stop();
    expect(notifications).toBe(0);
  });
});
