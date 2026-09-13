import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { movedBy, organizerBack, tileKeyAction } from "./pageOrganizerKeys.ts";

describe("tileKeyAction", () => {
  it("presses the tile on Enter and Space, like any button", () => {
    expect(tileKeyAction({ key: "Enter" })).toBe("activate");
    expect(tileKeyAction({ key: " " })).toBe("activate");
  });

  it("moves the page one slot with a modifier held", () => {
    expect(tileKeyAction({ key: "ArrowLeft", metaKey: true })).toBe("moveBack");
    expect(tileKeyAction({ key: "ArrowUp", ctrlKey: true })).toBe("moveBack");
    expect(tileKeyAction({ key: "ArrowRight", altKey: true })).toBe("moveForward");
    expect(tileKeyAction({ key: "ArrowDown", metaKey: true })).toBe("moveForward");
  });

  it("leaves an unmodified arrow to the gallery, which still has to scroll", () => {
    expect(tileKeyAction({ key: "ArrowRight" })).toBeNull();
    expect(tileKeyAction({ key: "ArrowDown", shiftKey: true })).toBeNull();
  });

  it("claims nothing else", () => {
    expect(tileKeyAction({ key: "Tab" })).toBeNull();
    expect(tileKeyAction({ key: "a", metaKey: true })).toBeNull();
    expect(tileKeyAction({ key: "Escape" })).toBeNull();
  });
});

describe("movedBy", () => {
  const pages = ["a", "b", "c", "d"];

  it("moves a page one slot in either direction", () => {
    expect(movedBy(pages, 2, -1)).toEqual(["a", "c", "b", "d"]);
    expect(movedBy(pages, 1, 1)).toEqual(["a", "c", "b", "d"]);
  });

  it("is not a move at either end — the gesture just stops", () => {
    expect(movedBy(pages, 0, -1)).toBeNull();
    expect(movedBy(pages, 3, 1)).toBeNull();
  });

  it("refuses an index that is not in the list", () => {
    expect(movedBy(pages, -1, 1)).toBeNull();
    expect(movedBy(pages, 9, -1)).toBeNull();
    expect(movedBy([], 0, 1)).toBeNull();
  });

  it("never mutates the list it was given", () => {
    const before = pages.slice();
    movedBy(pages, 0, 1);
    expect(pages).toEqual(before);
  });
});

/**
 * The hardware key leaves through the same door as Done. Calling the close handler outright
 * was the Discard button, and a whole re-arrangement went with one Back gesture.
 */
describe("organizerBack", () => {
  it("closes outright only when nothing is pending", () => {
    expect(organizerBack(false, false, false)).toBe("close");
  });

  it("asks what to do with a pending arrangement instead of discarding it", () => {
    expect(organizerBack(false, false, true)).toBe("askToSave");
  });

  it("is 'Keep editing' while the save sheet is up, and nothing while a copy is being written", () => {
    expect(organizerBack(false, true, true)).toBe("keepEditing");
    expect(organizerBack(true, false, true)).toBe("hold");
    expect(organizerBack(true, true, true)).toBe("hold");
  });

  it("is what the organizer's Back claim goes through", () => {
    // A component cannot be rendered here, so hold the wiring by its source: the claim must
    // not hand the close handler straight to the key.
    const src = readFileSync(new URL("./PageOrganizer.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/useBackButton\(onClose\)/);
    expect(src).toMatch(/useBackButton\(\(\) => \{[\s\S]*?organizerBack\(/);
  });
});
