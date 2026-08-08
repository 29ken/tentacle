import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  fingerNavigatesOnOpen,
  notePenContact,
  notePenPointer,
  penModeNow,
  readEverSeenPen,
  readPencilOnlyPref,
  resetPenPresence,
  syncPenModeForOpen,
  usePenPresence,
} from "./penPresence.ts";

/**
 * The suite runs under vitest's default `node` environment (there is no jsdom in this repo), so
 * `localStorage` does not exist. The module is written to degrade to in-memory when that is true —
 * which would make every persistence test below vacuously pass. So install a real in-memory
 * `localStorage` and test the remembering for real, since remembering is the entire point of the
 * change: the old policy re-guessed the default at every open and forgot what the user chose.
 */
beforeAll(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
});

/** Drop the in-memory mode without clearing storage — the closest thing here to a relaunch. */
const relaunch = (): void => {
  usePenPresence.setState({ penMode: false, seen: readEverSeenPen() });
};

describe("the finger-draw default, as a pure rule", () => {
  // iPadOS: `PKCanvasViewDrawingPolicy.default` respects the stored `prefersPencilOnlyDrawing`
  // whenever the tool picker is visible. It never consults hover, proximity or recency.
  it("obeys a stored preference, whichever way it points", () => {
    expect(fingerNavigatesOnOpen(true, false)).toBe(true); // chose Pencil-only, no Pencil seen yet
    expect(fingerNavigatesOnOpen(true, true)).toBe(true);
    expect(fingerNavigatesOnOpen(false, true)).toBe(false); // chose finger-draws DESPITE a Pencil
    expect(fingerNavigatesOnOpen(false, false)).toBe(false);
  });

  it("seeds from 'a Pencil has ever been here' only when the user has never chosen", () => {
    // Our stand-in for Apple's "Pencil-capable hardware, so default the preference ON".
    expect(fingerNavigatesOnOpen(null, true)).toBe(true);
    // A phone, or an iPad with no Pencil: Pencil-only would leave the tools inert, which is the
    // worse of the two errors — see `penRouting.ts`.
    expect(fingerNavigatesOnOpen(null, false)).toBe(false);
  });
});

describe("the Pencil latch", () => {
  beforeEach(resetPenPresence);

  it("starts with no Pencil and no Pencil mode", () => {
    expect(usePenPresence.getState().seen).toBe(false);
    expect(penModeNow()).toBe(false);
    expect(readEverSeenPen()).toBe(false);
  });

  it("latches `seen` on a pen pointer — but does NOT touch penMode", () => {
    notePenPointer("pen");
    expect(usePenPresence.getState().seen).toBe(true);
    // A sighting never arms the toggle. Which pointer writes is decided when the tools OPEN.
    expect(penModeNow()).toBe(false);
  });

  it("remembers the sighting across a relaunch", () => {
    notePenPointer("pen");
    relaunch();
    expect(readEverSeenPen()).toBe(true);
    expect(usePenPresence.getState().seen).toBe(true);
  });

  it("ignores a finger and a mouse", () => {
    notePenPointer("touch");
    notePenPointer("mouse");
    notePenPointer(undefined);
    expect(usePenPresence.getState().seen).toBe(false);
    expect(readEverSeenPen()).toBe(false);
    expect(penModeNow()).toBe(false);
  });
});

describe("a Pencil CONTACT hands the writing over", () => {
  beforeEach(resetPenPresence);

  it("takes the finger off writing the moment the pen touches down", () => {
    usePenPresence.getState().setPenMode(false); // the user turned ✋ Draw-with-finger ON
    notePenContact("pen");
    expect(penModeNow()).toBe(true); // …and picking the Pencil up takes it back off
    expect(usePenPresence.getState().seen).toBe(true); // the sighting is latched too
  });

  it("does NOT rewrite the stored preference — an automatic flip is not the user speaking", () => {
    // The whole point of the stored value is "what the user last SET". If a contact wrote it, one
    // pen touch would quietly cancel a standing "I draw with my finger" and they would have to say
    // it again every session. The live mode moves; the remembered choice does not.
    usePenPresence.getState().setPenMode(false);
    notePenContact("pen");
    expect(readPencilOnlyPref()).toBe(false);
    relaunch();
    syncPenModeForOpen();
    expect(penModeNow()).toBe(false); // next open still opens the way they left it
  });

  it("fires again after the user re-arms the finger mid-session", () => {
    notePenContact("pen");
    usePenPresence.getState().setPenMode(false); // "no, I want to draw with my finger"
    notePenContact("pen"); // …and then picks the Pencil back up
    expect(penModeNow()).toBe(true);
  });

  it("ignores a finger, a mouse and an unknown pointer", () => {
    usePenPresence.getState().setPenMode(false);
    notePenContact("touch");
    notePenContact("mouse");
    notePenContact(undefined);
    expect(penModeNow()).toBe(false);
    expect(usePenPresence.getState().seen).toBe(false);
  });
});

describe("opening the tools reads the preference — it does not re-guess", () => {
  beforeEach(resetPenPresence);

  it("demotes the finger once a Pencil has been seen on this device", () => {
    notePenPointer("pen");
    syncPenModeForOpen();
    expect(penModeNow()).toBe(true); // Draw-with-finger OFF: the Pencil writes, the finger navigates
  });

  it("does NOT need the Pencil to have been seen recently", () => {
    // The case the old recency window got wrong, and the reason for this whole change: Pencil
    // resting on the desk, tools opened with a FINGER tap, then the user picks the Pencil up. No
    // recent sighting — the old rule armed the finger and a resting palm drew on the score.
    notePenPointer("pen"); // seen at some point: minutes ago, or in a previous session
    relaunch(); // …and not since
    syncPenModeForOpen();
    expect(penModeNow()).toBe(true);
  });

  it("lets the finger draw on a device that has never seen a Pencil", () => {
    syncPenModeForOpen();
    expect(penModeNow()).toBe(false); // Draw-with-finger ON
  });

  it("replays the user's choice at the NEXT open, not the seeded default", () => {
    notePenPointer("pen"); // would seed Pencil-only…
    usePenPresence.getState().setPenMode(false); // …but the user says the finger draws
    relaunch(); // close, reopen — possibly a different piece, possibly tomorrow
    syncPenModeForOpen();
    expect(penModeNow()).toBe(false); // their choice stuck
  });

  it("replays a Pencil-only choice on a device with no Pencil sighting", () => {
    usePenPresence.getState().setPenMode(true);
    relaunch();
    syncPenModeForOpen();
    expect(penModeNow()).toBe(true);
  });

  it("does not itself count as the user speaking", () => {
    notePenPointer("pen");
    syncPenModeForOpen();
    expect(readPencilOnlyPref()).toBeNull(); // still unseeded — only the toggle writes a preference
  });
});

describe("the toggle is the user's, and is remembered", () => {
  beforeEach(resetPenPresence);

  it("STAYS where the user put it when the Pencil is merely seen again", () => {
    // A Pencil resting beside an M-series iPad emits hover pointers with no contact. Re-arming on
    // those would silently take finger-drawing away moments after the user asked for it.
    usePenPresence.getState().setPenMode(false);
    notePenPointer("pen");
    notePenPointer("pen");
    expect(penModeNow()).toBe(false);
  });

  it("can be flipped both ways, and each way is written down", () => {
    usePenPresence.getState().setPenMode(true);
    expect(penModeNow()).toBe(true);
    expect(readPencilOnlyPref()).toBe(true);
    usePenPresence.getState().setPenMode(false);
    expect(penModeNow()).toBe(false);
    expect(readPencilOnlyPref()).toBe(false);
  });

  it("records that the user spoke even when they chose the value already showing", () => {
    // Tapping the toggle twice lands back on the default, but the user has now CHOSEN it — the
    // next open must stop seeding, or a later first Pencil sighting would silently override them.
    expect(readPencilOnlyPref()).toBeNull();
    usePenPresence.getState().setPenMode(false); // already false
    expect(readPencilOnlyPref()).toBe(false);
    notePenPointer("pen");
    syncPenModeForOpen();
    expect(penModeNow()).toBe(false); // seeding would have made this true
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

  it("does not notify when an open lands on the mode already showing", () => {
    notePenPointer("pen");
    syncPenModeForOpen();
    let notifications = 0;
    const stop = usePenPresence.subscribe(() => {
      notifications += 1;
    });
    syncPenModeForOpen(); // same answer as last time
    stop();
    expect(notifications).toBe(0);
  });
});
