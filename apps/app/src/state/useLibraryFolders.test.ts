/**
 * The stamping half of the folders store.
 *
 * The merge that reconciles two devices (library/shelf/shelfMerge.ts) is only as good as
 * what the store records: an edit that forgets to stamp reads as having happened at the
 * dawn of time and quietly loses every merge it takes part in, and a removal that forgets
 * its grave is handed straight back by whichever device still has the entry. Those two
 * failures are invisible on one device — the library looks perfect right up until the
 * second one signs in — so they get pinned here.
 *
 * localStorage is absent under vitest, so the store degrades to in-memory; the persisted
 * shape is exactly the live state, which is what these read.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FUNDAMENTALS_FOLDER_ID, useLibraryFolders } from "./useLibraryFolders.ts";

const empty = () => ({
  folders: [
    {
      id: FUNDAMENTALS_FOLDER_ID,
      name: "Fundamentals",
      color: "teal" as const,
      locked: true,
      createdAt: 0,
    },
  ],
  membership: {},
  order: {},
  stamps: { folders: {}, membership: {}, order: {} },
  graves: { folders: {}, membership: {}, order: {} },
});

describe("useLibraryFolders stamping", () => {
  beforeEach(() => {
    useLibraryFolders.setState(empty());
  });

  it("stamps a folder when it is created", () => {
    const f = useLibraryFolders.getState().create("Bach");
    expect(useLibraryFolders.getState().stamps.folders[f.id]).toBeGreaterThan(0);
  });

  it("moves the stamp on every kind of folder edit", () => {
    const f = useLibraryFolders.getState().create("Bach");
    for (const edit of [
      () => useLibraryFolders.getState().rename(f.id, "Bach — recital"),
      () => useLibraryFolders.getState().recolor(f.id, "red"),
      () => useLibraryFolders.getState().toggleFavorite(f.id),
    ]) {
      const before = useLibraryFolders.getState().stamps.folders[f.id];
      useLibraryFolders.setState({
        stamps: {
          ...useLibraryFolders.getState().stamps,
          folders: { ...useLibraryFolders.getState().stamps.folders, [f.id]: before - 1000 },
        },
      });
      edit();
      expect(useLibraryFolders.getState().stamps.folders[f.id]).toBeGreaterThan(before - 1000);
    }
  });

  it("buries a deleted folder and forgets its stamp", () => {
    const f = useLibraryFolders.getState().create("Bach");
    useLibraryFolders.getState().remove(f.id);
    expect(useLibraryFolders.getState().graves.folders[f.id]).toBeGreaterThan(0);
    // Never both alive and buried, or the merge's answer depends on which map it reads.
    expect(useLibraryFolders.getState().stamps.folders[f.id]).toBeUndefined();
  });

  it("refuses to delete — or bury — a locked folder", () => {
    useLibraryFolders.getState().remove(FUNDAMENTALS_FOLDER_ID);
    expect(useLibraryFolders.getState().folders.some((f) => f.id === FUNDAMENTALS_FOLDER_ID)).toBe(
      true,
    );
    expect(useLibraryFolders.getState().graves.folders[FUNDAMENTALS_FOLDER_ID]).toBeUndefined();
  });

  it("stamps a filing and buries an un-filing", () => {
    const f = useLibraryFolders.getState().create("Bach");
    useLibraryFolders.getState().assign("scan:1", f.id);
    expect(useLibraryFolders.getState().stamps.membership["scan:1"]).toBeGreaterThan(0);
    expect(useLibraryFolders.getState().graves.membership["scan:1"]).toBeUndefined();

    // Dragged back out to the root: an absence, which needs a grave or the other device
    // hands the piece back into the folder it was dragged out of.
    useLibraryFolders.getState().assign("scan:1", null);
    expect(useLibraryFolders.getState().graves.membership["scan:1"]).toBeGreaterThan(0);
    expect(useLibraryFolders.getState().stamps.membership["scan:1"]).toBeUndefined();

    // …and re-filing clears the grave again.
    useLibraryFolders.getState().assign("scan:1", f.id);
    expect(useLibraryFolders.getState().graves.membership["scan:1"]).toBeUndefined();
    expect(useLibraryFolders.getState().stamps.membership["scan:1"]).toBeGreaterThan(0);
  });

  it("does not bury a document that was never filed anywhere", () => {
    useLibraryFolders.getState().assign("scan:never", null);
    expect(useLibraryFolders.getState().graves.membership["scan:never"]).toBeUndefined();
  });

  it("stamps the view that was re-sorted, and only that one", () => {
    useLibraryFolders.getState().reorder("root", ["scan:1", "scan:2"]);
    expect(useLibraryFolders.getState().stamps.order.root).toBeGreaterThan(0);
    expect(Object.keys(useLibraryFolders.getState().stamps.order)).toEqual(["root"]);
  });

  it("stamps the views a deleted document was dragged out of", () => {
    useLibraryFolders.getState().reorder("root", ["scan:1", "scan:2"]);
    useLibraryFolders.getState().reorder("other", ["scan:9"]);
    const untouched = useLibraryFolders.getState().stamps.order.other;
    useLibraryFolders.getState().assign("scan:1", null);
    useLibraryFolders.getState().forget("scan:1");
    expect(useLibraryFolders.getState().order.root).toEqual(["scan:2"]);
    // The view that never held it is not restamped — an unrelated stamp bump would make
    // the other device think its own ordering had been superseded.
    expect(useLibraryFolders.getState().stamps.order.other).toBe(untouched);
  });

  it("re-parents a deleted folder's children and stamps them", () => {
    const outer = useLibraryFolders.getState().create("Outer");
    const middle = useLibraryFolders.getState().create("Middle");
    const inner = useLibraryFolders.getState().create("Inner");
    useLibraryFolders.getState().moveFolder(middle.id, outer.id);
    useLibraryFolders.getState().moveFolder(inner.id, middle.id);
    useLibraryFolders.getState().assign("scan:1", middle.id);

    useLibraryFolders.getState().remove(middle.id);
    const s = useLibraryFolders.getState();
    expect(s.folders.find((f) => f.id === inner.id)?.parentId).toBe(outer.id);
    expect(s.stamps.folders[inner.id]).toBeGreaterThan(0); // the move must travel too
    expect(s.membership["scan:1"]).toBe(outer.id);
    expect(s.stamps.membership["scan:1"]).toBeGreaterThan(0);
    expect(s.graves.folders[middle.id]).toBeGreaterThan(0);
  });

  it("sends a top-level folder's documents to the root, buried", () => {
    const f = useLibraryFolders.getState().create("Bach");
    useLibraryFolders.getState().assign("scan:1", f.id);
    useLibraryFolders.getState().remove(f.id);
    const s = useLibraryFolders.getState();
    expect(s.membership["scan:1"]).toBeUndefined();
    expect(s.graves.membership["scan:1"]).toBeGreaterThan(0);
  });

  it("hydrate replaces everything, stamps included", () => {
    useLibraryFolders.getState().create("Local");
    useLibraryFolders.getState().hydrate({
      folders: [{ id: "a", name: "FromAccount", color: "blue", createdAt: 5 }],
      membership: { "scan:1": "a" },
      order: { root: ["folder:a"] },
      stamps: { folders: { a: 7 }, membership: { "scan:1": 8 }, order: { root: 9 } },
      graves: { folders: { old: 3 }, membership: {}, order: {} },
    });
    const s = useLibraryFolders.getState();
    expect(s.folders.map((f) => f.id).sort()).toEqual(["a", FUNDAMENTALS_FOLDER_ID]);
    expect(s.stamps.folders.a).toBe(7);
    expect(s.graves.folders.old).toBe(3);
    // The built-in folder is put back whatever the account said, so generated sheets
    // always have somewhere to live.
    expect(s.folders.find((f) => f.id === FUNDAMENTALS_FOLDER_ID)?.locked).toBe(true);
  });
});
