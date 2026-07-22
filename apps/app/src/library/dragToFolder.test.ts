import { describe, expect, it } from "vitest";
import {
  DRAG,
  ROOT_TARGET,
  folderAtPoint,
  mouseShouldDrag,
  touchIntent,
  travel,
  type DropTarget,
} from "./dragToFolder.ts";

const rect = (left: number, top: number, right: number, bottom: number): DropTarget["rect"] => ({
  left,
  top,
  right,
  bottom,
});

describe("travel", () => {
  it("is the straight-line distance", () => {
    expect(travel(3, 4)).toBe(5);
    expect(travel(0, 0)).toBe(0);
  });
});

describe("touchIntent", () => {
  it("keeps waiting while the finger barely moves — a hold, not a scroll", () => {
    expect(touchIntent(2, 3)).toBe("wait");
    // Exactly at the slop is still a hold (boundary is exclusive).
    expect(touchIntent(DRAG.SCROLL_SLOP_PX, 0)).toBe("wait");
  });

  it("reads real travel as a scroll and abandons the lift", () => {
    expect(touchIntent(0, DRAG.SCROLL_SLOP_PX + 1)).toBe("scroll");
    expect(touchIntent(40, 40)).toBe("scroll");
  });
});

describe("mouseShouldDrag", () => {
  it("waits until the pointer clears the start threshold", () => {
    expect(mouseShouldDrag(1, 1)).toBe(false);
    expect(mouseShouldDrag(DRAG.MOUSE_START_PX, 0)).toBe(true);
    expect(mouseShouldDrag(10, 0)).toBe(true);
  });
});

describe("folderAtPoint", () => {
  const targets: DropTarget[] = [
    { id: "a", rect: rect(0, 0, 100, 100) },
    { id: "b", rect: rect(200, 0, 300, 100) },
  ];

  it("returns the folder whose box contains the point", () => {
    expect(folderAtPoint(50, 50, targets, 0)).toBe("a");
    expect(folderAtPoint(250, 50, targets, 0)).toBe("b");
  });

  it("returns null in the gap between folders", () => {
    expect(folderAtPoint(150, 50, targets, 0)).toBe(null);
  });

  it("pads the hit box so a near-miss still drops", () => {
    // 6px outside 'a' on the right — inside the default pad, outside a zero pad.
    expect(folderAtPoint(106, 50, targets, 0)).toBe(null);
    expect(folderAtPoint(106, 50, targets)).toBe("a");
  });

  it("lets a later (on-top) target win an overlap", () => {
    const overlapping: DropTarget[] = [
      { id: "under", rect: rect(0, 0, 100, 100) },
      { id: "over", rect: rect(50, 50, 150, 150) },
    ];
    expect(folderAtPoint(75, 75, overlapping, 0)).toBe("over");
  });

  it("has a stable root sentinel distinct from any real id", () => {
    expect(ROOT_TARGET).not.toBe("");
    expect(folderAtPoint(50, 50, [{ id: ROOT_TARGET, rect: rect(0, 0, 100, 100) }], 0)).toBe(ROOT_TARGET);
  });
});
