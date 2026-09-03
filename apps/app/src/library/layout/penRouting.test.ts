import { describe, expect, it } from "vitest";
import {
  fingerDrawLock,
  fingerGesture,
  isDeliberatePointer,
  isPenPointer,
  penSeenForRouting,
  routePointer,
  secondFingerNavigates,
  WRITER_DEFAULT_TOOL,
  type AnnotTool,
} from "./penRouting.ts";

/** Every tool the bar can arm that this policy table names (`text` is PDF-only chrome). */
const ALL_TOOLS: AnnotTool[] = ["select", "stamp", "pen", "highlighter", "eraser"];

const route = (tool: AnnotTool, pointerType: string | undefined, penSeen: boolean) =>
  routePointer({ tool, pointerType, penSeen });

describe("the Apple Pencil policy", () => {
  it("always lets the pen draw, whatever the finger is doing", () => {
    expect(route("pen", "pen", true)).toBe("draw");
    expect(route("highlighter", "pen", true)).toBe("draw");
    expect(route("eraser", "pen", true)).toBe("erase");
    expect(route("stamp", "pen", true)).toBe("stamp");
  });

  it("pans on a finger once a Pencil has been seen — the palm-rejection latch", () => {
    // A resting palm arrives as an ordinary touch, indistinguishable from a deliberate
    // finger, so the latch is the only signal available.
    expect(route("pen", "touch", true)).toBe("pan");
    expect(route("eraser", "touch", true)).toBe("pan");
  });

  it("lets a finger draw when no Pencil has ever been seen", () => {
    // Without this, every phone and every Pencil-less iPad would find the tools inert.
    expect(route("pen", "touch", false)).toBe("draw");
    expect(route("stamp", "touch", false)).toBe("stamp");
  });

  it("treats a mouse as deliberate — a cursor cannot rest on the glass by accident", () => {
    expect(route("pen", "mouse", true)).toBe("draw");
  });

  it("keeps the tools working on a pointer type it has never heard of", () => {
    expect(isDeliberatePointer(undefined)).toBe(true);
    expect(isDeliberatePointer("")).toBe(true);
    expect(route("pen", "someFutureStylus", true)).toBe("draw");
  });

  it("pans with any pointer while the read-only tool is selected", () => {
    expect(route("select", "pen", false)).toBe("pan");
    expect(route("select", "touch", false)).toBe("pan");
  });
});

describe("the GoodNotes guarantee — the Pencil is the only thing that writes", () => {
  it("routes the pen to its tool's action for EVERY tool, whatever penSeen is", () => {
    // The pen is never demoted to pan: picking it up always writes, which is the whole point.
    for (const penSeen of [true, false]) {
      expect(route("select", "pen", penSeen)).toBe("pan"); // select's action IS pan
      expect(route("stamp", "pen", penSeen)).toBe("stamp");
      expect(route("pen", "pen", penSeen)).toBe("draw");
      expect(route("highlighter", "pen", penSeen)).toBe("draw");
      expect(route("eraser", "pen", penSeen)).toBe("erase");
    }
  });

  it("gives a finger NOTHING but pan once a Pencil has been seen — no stray touch draw", () => {
    // This is the palm-rejection contract the two overlays depend on: after penSeen, a touch
    // (a resting palm, or the hand holding the iPad) can only ever scroll, never mark.
    for (const tool of ALL_TOOLS) {
      expect(route(tool, "touch", true)).toBe("pan");
    }
  });

  it("still lets a finger use every tool when no Pencil has ever been seen", () => {
    // Phones and Pencil-less iPads keep working — a finger is deliberate when it is all there is.
    expect(route("select", "touch", false)).toBe("pan");
    expect(route("stamp", "touch", false)).toBe("stamp");
    expect(route("pen", "touch", false)).toBe("draw");
    expect(route("highlighter", "touch", false)).toBe("draw");
    expect(route("eraser", "touch", false)).toBe("erase");
  });
});

describe("the BARE SURFACE beside a page — the grey letterbox, the seam, the safe-area padding", () => {
  it("gives an armed pen no navigation to fall back on, wherever it lands", () => {
    // Regression for "change to the eraser, put the Pencil straight down, the page turns". The
    // per-page overlay only covers the PAGES; a contact on the grey either side reaches the
    // reader's own surface handler, which used to hand it to the page-turn navigator (and, with
    // `slide`, to the native scroll-snap) without asking who was allowed to write. The surface
    // asks THIS table now and swallows anything that is not a pan, so the answer for a Pencil
    // with a writer armed has to be the tool for every tool — never "pan".
    for (const tool of ALL_TOOLS.filter((t) => t !== "select")) {
      for (const penSeen of [true, false]) {
        expect(route(tool, "pen", penSeen)).not.toBe("pan");
      }
    }
  });

  it("still turns the page for a Pencil in READ mode — a hand holding a pointer", () => {
    // The other half of Ken's ask: with nothing armed a pen swipe navigates exactly like a
    // finger, so the surface must keep receiving it.
    expect(route("select", "pen", true)).toBe("pan");
    expect(route("select", "touch", true)).toBe("pan");
  });

  it("keeps the FINGER a navigator out there while the Pencil writes", () => {
    // Pencil-only mode is the GoodNotes split: the pen is swallowed on the grey, the finger
    // still swipes to turn and pinches to zoom.
    expect(route("eraser", "touch", true)).toBe("pan");
    expect(route("pen", "touch", true)).toBe("pan");
  });
});

describe("the latch", () => {
  it("is flipped only by a real pen — a mouse click must not disable finger drawing", () => {
    expect(isPenPointer("pen")).toBe(true);
    expect(isPenPointer("mouse")).toBe(false);
    expect(isPenPointer("touch")).toBe(false);
    expect(isPenPointer(undefined)).toBe(false);
  });
});

describe("the two-latch merge — a finger cannot draw when EITHER latch has seen the pen", () => {
  it("OR's the reactive prop and the local ref", () => {
    expect(penSeenForRouting(false, false)).toBe(false);
    expect(penSeenForRouting(true, false)).toBe(true);
    expect(penSeenForRouting(false, true)).toBe(true);
    expect(penSeenForRouting(true, true)).toBe(true);
  });

  it("pans a finger when the Pencil armed the writer via the sheet BENEATH the overlay", () => {
    // Regression for the notation-surface bug: the pen lands on the sheet in read mode, so the
    // parent's `penSeen` latches true but the overlay's own ref never saw that pen event. A
    // finger arriving next must still pan, not draw with the auto-armed writer.
    const propLatched = true;
    const localRefMissedIt = false;
    expect(route("pen", "touch", penSeenForRouting(propLatched, localRefMissedIt))).toBe("pan");
    expect(route("stamp", "touch", penSeenForRouting(propLatched, localRefMissedIt))).toBe("pan");
    expect(route("eraser", "touch", penSeenForRouting(propLatched, localRefMissedIt))).toBe("pan");
  });

  it("still lets the pen's OWN first stroke draw before the reactive latch commits", () => {
    // The pen lands directly on the overlay: the local ref is set synchronously in the same
    // handler, but the parent prop has not re-rendered yet. The ref half of the OR carries it.
    const propNotCommittedYet = false;
    const localRefJustSet = true;
    expect(route("pen", "pen", penSeenForRouting(propNotCommittedYet, localRefJustSet))).toBe("draw");
  });

  it("keeps a finger drawing when NEITHER latch has seen a pen (phones / Pencil-less iPads)", () => {
    expect(route("pen", "touch", penSeenForRouting(false, false))).toBe("draw");
  });
});

describe("the finger-only draw lock — a finger navigates the instant a Pencil is in use", () => {
  it("locks navigation ONLY while a tool is armed AND no Pencil has been seen", () => {
    expect(fingerDrawLock(true, false)).toBe(true); // finger-only, tool armed: finger IS the tool
    expect(fingerDrawLock(true, true)).toBe(false); // Pencil in use: finger pans AND zooms
    expect(fingerDrawLock(false, false)).toBe(false); // read mode: finger navigates
    expect(fingerDrawLock(false, true)).toBe(false);
  });

  it("frees zoom once the Pencil has been seen — the writer tool is permanent by then", () => {
    // Regression for the PDF reader: after penSeen the tool can never return to select, so
    // `drawing` stays true forever; the zoom gates must key off this predicate, not bare
    // `drawing`, or a finger could pan but never pinch/double-tap zoom for the rest of the
    // session. `false` here means the gates DO run and zoom is reachable.
    const drawingPermanentlyTrue = true;
    expect(fingerDrawLock(drawingPermanentlyTrue, true)).toBe(false);
  });
});

describe("the finger gesture split — pen holds touch-action:none, so fingers are hand-driven", () => {
  it("pinches on two or more fingers, whatever the zoom", () => {
    expect(fingerGesture(2, false)).toBe("pinch");
    expect(fingerGesture(2, true)).toBe("pinch");
    expect(fingerGesture(3, false)).toBe("pinch"); // a stray third finger still pinches, never draws
  });

  it("distinguishes a one-finger PAN when zoomed from a one-finger page TURN at fit", () => {
    // The one non-obvious case: the same single finger means different things by zoom state.
    expect(fingerGesture(1, true)).toBe("pan");
    expect(fingerGesture(1, false)).toBe("turn");
  });

  it("does nothing with no fingers down", () => {
    expect(fingerGesture(0, false)).toBe("none");
    expect(fingerGesture(0, true)).toBe("none");
  });
});

describe("the second finger, while the FINGER is the writer", () => {
  it("takes over as navigation, so pinch-zoom is reachable with Draw-with-finger on", () => {
    // The reported bug: with the ✋ toggle on, the surface is `touch-action: none` for the whole
    // session, so a pinch did nothing at all — you had to turn drawing off, zoom, turn it on.
    expect(secondFingerNavigates("touch", true)).toBe(true);
  });

  it("leaves a resting palm swallowed once the PENCIL is the writer", () => {
    // The palm-rejection promise: a touch beside a live pen line must never zoom the page out from
    // under it. That is the whole reason this cannot simply be "two fingers always pinch".
    expect(secondFingerNavigates("touch", false)).toBe(false);
  });

  it("never fires for a deliberate pointer — a Pencil beside a finger is a writer, not a pinch", () => {
    expect(secondFingerNavigates("pen", true)).toBe(false);
    expect(secondFingerNavigates("mouse", true)).toBe(false);
    // An unknown type is trusted to draw (`UNKNOWN_POINTER_DRAWS`), so it is deliberate here too:
    // the two questions must give the same answer or a stray contact could both draw AND pinch.
    expect(secondFingerNavigates(undefined, true)).toBe(false);
    expect(secondFingerNavigates("", true)).toBe(false);
  });
});

describe("the bar's writer default", () => {
  it("defaults a Pencil to a writer, not a stamp or a dead mode", () => {
    // Whatever the surface arms when the tools open must actually draw — so the route of the
    // default tool, on a pen, is a mark and not a pan.
    expect(route(WRITER_DEFAULT_TOOL, "pen", true)).toBe("draw");
  });
});
