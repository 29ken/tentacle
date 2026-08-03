import { describe, expect, it } from "vitest";
import {
  DRAG,
  ROOT_TARGET,
  folderAtPoint,
  insertionIndex,
  mouseShouldDrag,
  touchIntent,
  travel,
  type DropTarget,
  type GridTile,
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

  it("accepts only a folder's centre, leaving its outer band to reordering", () => {
    // Core 0.5 of a 100px box = the middle 50px, i.e. 25…75.
    const core: DropTarget[] = [{ id: "a", rect: rect(0, 0, 100, 100), core: 0.5 }];
    expect(folderAtPoint(50, 50, core)).toBe("a");
    expect(folderAtPoint(30, 50, core)).toBe("a");
    expect(folderAtPoint(10, 50, core)).toBe(null); // inside the tile, outside its core
    expect(folderAtPoint(50, 90, core)).toBe(null);
  });

  it("does not pad a core target — the padding would eat the reorder band", () => {
    const core: DropTarget[] = [{ id: "a", rect: rect(0, 0, 100, 100), core: 0.5 }];
    expect(folderAtPoint(80, 50, core)).toBe(null); // 5px outside the core, under the pad
  });
});

describe("insertionIndex", () => {
  // Two rows of two 100px tiles, 20px apart.
  const tiles: GridTile[] = [
    { id: "a", rect: rect(0, 0, 100, 100) },
    { id: "b", rect: rect(120, 0, 220, 100) },
    { id: "c", rect: rect(0, 120, 100, 220) },
    { id: "d", rect: rect(120, 120, 220, 220) },
  ];

  it("inserts before or after a tile depending on which half is under the pointer", () => {
    expect(insertionIndex(20, 50, tiles)).toBe(0); // left half of 'a'
    expect(insertionIndex(80, 50, tiles)).toBe(1); // right half of 'a'
    expect(insertionIndex(140, 50, tiles)).toBe(1); // left half of 'b'
    expect(insertionIndex(200, 50, tiles)).toBe(2); // right half of 'b'
  });

  it("resolves the gutter between two tiles to the seam between them", () => {
    expect(insertionIndex(110, 50, tiles)).toBe(1);
  });

  it("reads the right row, so a wrapped grid inserts where it looks like it will", () => {
    expect(insertionIndex(20, 170, tiles)).toBe(2); // before 'c', on the second row
    expect(insertionIndex(200, 170, tiles)).toBe(4); // past 'd' — the end of the grid
  });

  it("still answers past the ragged tail of the last row", () => {
    expect(insertionIndex(400, 170, tiles)).toBe(4);
    expect(insertionIndex(20, 400, tiles)).toBe(2); // below the grid, under 'c'
  });

  it("puts the first tile of an empty grid at index 0", () => {
    expect(insertionIndex(50, 50, [])).toBe(0);
  });

  describe("list axis", () => {
    // Three full-width 56px rows, stacked — the list view's layout.
    const rows: GridTile[] = [
      { id: "a", rect: rect(0, 0, 360, 56) },
      { id: "b", rect: rect(0, 56, 360, 112) },
      { id: "c", rect: rect(0, 112, 360, 168) },
    ];

    it("splits a row across its middle, so a drop lands above or below it", () => {
      expect(insertionIndex(180, 10, rows, "list")).toBe(0); // top half of 'a'
      expect(insertionIndex(180, 46, rows, "list")).toBe(1); // bottom half of 'a'
      expect(insertionIndex(180, 66, rows, "list")).toBe(1); // top half of 'b'
      expect(insertionIndex(180, 160, rows, "list")).toBe(3); // past 'c' — end of the list
    });

    it("ignores which side of a row the finger is on", () => {
      // A row spans the screen, so the board's left/right rule would put the seam in the
      // middle of the title — same y must give the same answer either side.
      expect(insertionIndex(10, 10, rows, "list")).toBe(0);
      expect(insertionIndex(350, 10, rows, "list")).toBe(0);
      expect(insertionIndex(10, 46, rows, "list")).toBe(1);
      expect(insertionIndex(350, 46, rows, "list")).toBe(1);
    });

    it("leaves the board's left/right rule alone", () => {
      expect(insertionIndex(350, 10, rows)).toBe(1); // right half of 'a', grid axis
      expect(insertionIndex(10, 10, rows)).toBe(0);
    });
  });
});
