import { describe, expect, it } from "vitest";
import { isDeliberatePointer, isPenPointer, routePointer, type AnnotTool } from "./penRouting.ts";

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

describe("the latch", () => {
  it("is flipped only by a real pen — a mouse click must not disable finger drawing", () => {
    expect(isPenPointer("pen")).toBe(true);
    expect(isPenPointer("mouse")).toBe(false);
    expect(isPenPointer("touch")).toBe(false);
    expect(isPenPointer(undefined)).toBe(false);
  });
});
