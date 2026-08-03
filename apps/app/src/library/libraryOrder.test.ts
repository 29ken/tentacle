import { describe, expect, it } from "vitest";
import {
  applyOrder,
  folderIdOf,
  folderItemId,
  forgetFromOrders,
  isFolderItem,
  moveTo,
  moveWithin,
  nudgeWithin,
  orderScope,
} from "./libraryOrder.ts";

describe("item ids", () => {
  it("namespaces a folder apart from any document key", () => {
    expect(folderItemId("abc")).toBe("folder:abc");
    expect(isFolderItem(folderItemId("abc"))).toBe(true);
    expect(folderIdOf(folderItemId("abc"))).toBe("abc");
  });

  it("leaves document keys alone", () => {
    expect(isFolderItem("scan:9")).toBe(false);
    expect(isFolderItem("piece:imslp:1234")).toBe(false);
    expect(folderIdOf("scan:9")).toBe(null);
  });
});

describe("orderScope", () => {
  it("separates the root from each folder's own view", () => {
    expect(orderScope(null)).toBe("root");
    expect(orderScope("f1")).toBe("f1");
    expect(orderScope("f1")).not.toBe(orderScope("f2"));
  });
});

describe("applyOrder", () => {
  const natural = ["folder:a", "folder:b", "scan:1", "scan:2"];

  it("keeps the natural order until the grid has been sorted by hand", () => {
    expect(applyOrder(natural, undefined)).toEqual(natural);
    expect(applyOrder(natural, [])).toEqual(natural);
  });

  it("mixes folders and documents into one saved sequence", () => {
    const saved = ["scan:1", "folder:a", "scan:2", "folder:b"];
    expect(applyOrder(natural, saved)).toEqual(saved);
  });

  it("drops ids that no longer exist", () => {
    expect(applyOrder(["scan:1"], ["folder:gone", "scan:1", "scan:deleted"])).toEqual(["scan:1"]);
  });

  it("appends anything added since the sort, in its natural order", () => {
    // "scan:2" and the new folder were never dragged, so they go after the arrangement.
    expect(applyOrder(natural, ["scan:1", "folder:b"])).toEqual([
      "scan:1",
      "folder:b",
      "folder:a",
      "scan:2",
    ]);
  });

  it("ignores a duplicated id rather than listing a tile twice", () => {
    expect(applyOrder(["scan:1", "scan:2"], ["scan:2", "scan:2", "scan:1"])).toEqual([
      "scan:2",
      "scan:1",
    ]);
  });

  it("falls back to natural when the saved order has nothing left in it", () => {
    expect(applyOrder(natural, ["scan:gone"])).toEqual(natural);
  });
});

describe("moveTo", () => {
  const ids = ["a", "b", "c", "d"];

  it("moves a tile earlier, to the slot the caret marked", () => {
    expect(moveTo(ids, "d", 1)).toEqual(["a", "d", "b", "c"]);
    expect(moveTo(ids, "c", 0)).toEqual(["c", "a", "b", "d"]);
  });

  it("moves a tile later, allowing for its own slot closing up behind it", () => {
    // Insertion index 3 is "before d" while a is still in place → a lands between c and d.
    expect(moveTo(ids, "a", 3)).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(ids, "a", 4)).toEqual(["b", "c", "d", "a"]);
  });

  it("is a no-op when the tile is dropped back where it started", () => {
    expect(moveTo(ids, "b", 1)).toBe(ids);
    expect(moveTo(ids, "b", 2)).toBe(ids); // just after itself is the same slot
  });

  it("clamps an index past the ends and ignores an unknown id", () => {
    expect(moveTo(ids, "a", 99)).toEqual(["b", "c", "d", "a"]);
    expect(moveTo(ids, "d", -5)).toEqual(["d", "a", "b", "c"]);
    expect(moveTo(ids, "zz", 1)).toBe(ids);
  });

  it("interleaves a folder between two documents", () => {
    expect(moveTo(["scan:1", "scan:2", "folder:a"], "folder:a", 1)).toEqual([
      "scan:1",
      "folder:a",
      "scan:2",
    ]);
  });
});

describe("moveWithin", () => {
  const all = ["a", "b", "c", "d"];

  it("matches moveTo when nothing is filtered out", () => {
    expect(moveWithin(all, all, "a", 3)).toEqual(["b", "c", "a", "d"]);
    expect(moveWithin(all, all, "d", 1)).toEqual(["a", "d", "b", "c"]);
    expect(moveWithin(all, all, "b", 1)).toBe(all); // dropped back where it started
  });

  it("lands the tile beside its new on-screen neighbour, leaving hidden tiles put", () => {
    // Only a and d match the filter; dropping d before a on screen must not jump it past
    // b and c — it lands immediately ahead of a, and b/c stay in their own places.
    expect(moveWithin(all, ["a", "d"], "d", 0)).toEqual(["d", "a", "b", "c"]);
    // Dropping a after d on screen puts it straight after d in the full order.
    expect(moveWithin(all, ["a", "d"], "a", 2)).toEqual(["b", "c", "d", "a"]);
  });

  it("keeps a hidden run together behind the tile it follows", () => {
    // Visible: a, c. Move c ahead of a → c sits before a; b and d are untouched.
    expect(moveWithin(all, ["a", "c"], "c", 0)).toEqual(["c", "a", "b", "d"]);
  });

  it("ignores a tile that isn't on screen", () => {
    expect(moveWithin(all, ["a", "d"], "b", 0)).toBe(all);
  });
});

describe("nudgeWithin", () => {
  const ids = ["a", "b", "c"];

  it("swaps with the neighbour on that side", () => {
    expect(nudgeWithin(ids, ids, "b", -1)).toEqual(["b", "a", "c"]);
    expect(nudgeWithin(ids, ids, "b", 1)).toEqual(["a", "c", "b"]);
  });

  it("stays put at either end, and ignores an unknown id", () => {
    expect(nudgeWithin(ids, ids, "a", -1)).toBe(ids);
    expect(nudgeWithin(ids, ids, "c", 1)).toBe(ids);
    expect(nudgeWithin(ids, ids, "zz", 1)).toBe(ids);
  });

  it("steps past what the filter hides — one place on screen, not one place in the list", () => {
    const all = ["a", "b", "c", "d"];
    expect(nudgeWithin(all, ["a", "d"], "a", 1)).toEqual(["b", "c", "d", "a"]);
    expect(nudgeWithin(all, ["a", "d"], "d", -1)).toEqual(["d", "a", "b", "c"]);
  });
});

describe("forgetFromOrders", () => {
  it("drops a deleted item from every view that listed it", () => {
    const orders = { root: ["scan:1", "folder:a"], f1: ["scan:1", "scan:2"] };
    expect(forgetFromOrders(orders, "scan:1")).toEqual({ root: ["folder:a"], f1: ["scan:2"] });
  });

  it("leaves untouched lists identical, so no needless re-render", () => {
    const orders = { root: ["scan:1"] };
    expect(forgetFromOrders(orders, "scan:9").root).toBe(orders.root);
  });
});
