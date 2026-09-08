import { describe, expect, it } from "vitest";
import { movedBy, tileKeyAction } from "./pageOrganizerKeys.ts";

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
