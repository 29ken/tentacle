import { describe, expect, it } from "vitest";
import { canNest, liveParentId, type ParentLink } from "./folderNest.ts";

/** a ← b ← c (c inside b inside a), with d loose at the root. */
const tree: ParentLink[] = [
  { id: "a" },
  { id: "b", parentId: "a" },
  { id: "c", parentId: "b" },
  { id: "d" },
];

describe("liveParentId", () => {
  it("returns the parent while it exists", () => {
    expect(liveParentId(tree, tree[1])).toBe("a");
    expect(liveParentId(tree, tree[2])).toBe("b");
  });

  it("reads a folder with no parent as root", () => {
    expect(liveParentId(tree, tree[0])).toBeNull();
  });

  it("reads a stale link (parent since deleted) as root, not invisible", () => {
    expect(liveParentId(tree, { id: "x", parentId: "gone" })).toBeNull();
  });
});

describe("canNest", () => {
  it("allows moving to the root unconditionally", () => {
    expect(canNest(tree, "c", null)).toBe(true);
  });

  it("allows filing under a folder outside its own subtree", () => {
    expect(canNest(tree, "d", "c")).toBe(true); // loose folder into the deepest one
    expect(canNest(tree, "c", "a")).toBe(true); // hoisting a grandchild up a level
  });

  it("refuses a folder into itself", () => {
    expect(canNest(tree, "a", "a")).toBe(false);
  });

  it("refuses a folder into its own child and grandchild", () => {
    expect(canNest(tree, "a", "b")).toBe(false);
    expect(canNest(tree, "a", "c")).toBe(false);
  });

  it("refuses an unknown destination", () => {
    expect(canNest(tree, "a", "gone")).toBe(false);
  });

  it("terminates on an already-cyclic store instead of hanging", () => {
    const cyclic: ParentLink[] = [
      { id: "p", parentId: "q" },
      { id: "q", parentId: "p" },
      { id: "z" },
    ];
    expect(canNest(cyclic, "z", "p")).toBe(true); // z isn't in the loop
    expect(canNest(cyclic, "p", "q")).toBe(false); // p is
  });
});
