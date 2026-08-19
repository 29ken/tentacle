import { describe, expect, it } from "vitest";
import type { LibraryFolder } from "../../state/useLibraryFolders.ts";
import { emptyShelf, pruneShelf, GRAVE_TTL_MS, type ShelfDoc } from "./shelfDoc.ts";
import { mergeShelf, shelfSignature } from "./shelfMerge.ts";

const folder = (id: string, name: string, parentId?: string): LibraryFolder => ({
  id,
  name,
  color: "blue",
  createdAt: 1000,
  ...(parentId ? { parentId } : {}),
});

/** A shelf with one folder, stamped. */
function withFolder(id: string, name: string, at: number, parentId?: string): ShelfDoc {
  const doc = emptyShelf();
  doc.folders[id] = folder(id, name, parentId);
  doc.at.folders[id] = at;
  return doc;
}

describe("mergeShelf", () => {
  it("keeps folders only one device has", () => {
    const phone = withFolder("a", "Bach", 10);
    const pad = withFolder("b", "Scales", 20);
    const merged = mergeShelf(phone, pad);
    expect(Object.keys(merged.folders).sort()).toEqual(["a", "b"]);
  });

  it("takes the later of two edits to the same folder", () => {
    const older = withFolder("a", "Bach", 10);
    const newer = withFolder("a", "Bach — recital", 20);
    expect(mergeShelf(older, newer).folders.a.name).toBe("Bach — recital");
    expect(mergeShelf(newer, older).folders.a.name).toBe("Bach — recital");
  });

  it("makes a deletion stick instead of the other device handing it back", () => {
    const stillHasIt = withFolder("a", "Bach", 10);
    const deleted = emptyShelf();
    deleted.gone.folders.a = 20;
    expect(mergeShelf(stillHasIt, deleted).folders.a).toBeUndefined();
    expect(mergeShelf(deleted, stillHasIt).folders.a).toBeUndefined();
  });

  it("lets a re-add beat an older deletion", () => {
    const deleted = emptyShelf();
    deleted.gone.folders.a = 10;
    const readded = withFolder("a", "Bach", 20);
    expect(mergeShelf(deleted, readded).folders.a?.name).toBe("Bach");
    // …and the grave is dropped, so the entry isn't both alive and buried.
    expect(mergeShelf(deleted, readded).gone.folders.a).toBeUndefined();
  });

  it("resolves an edit against a deletion by which happened later", () => {
    const renamedLate = withFolder("a", "Bach — recital", 30);
    const deletedEarly = emptyShelf();
    deletedEarly.gone.folders.a = 20;
    expect(mergeShelf(renamedLate, deletedEarly).folders.a?.name).toBe("Bach — recital");

    const renamedEarly = withFolder("a", "Bach", 10);
    const deletedLate = emptyShelf();
    deletedLate.gone.folders.a = 20;
    expect(mergeShelf(renamedEarly, deletedLate).folders.a).toBeUndefined();
  });

  it("resolves filing per document, not per library", () => {
    const phone = emptyShelf();
    phone.membership["scan:1"] = "bach";
    phone.at.membership["scan:1"] = 10;
    const pad = emptyShelf();
    pad.membership["scan:2"] = "scales";
    pad.at.membership["scan:2"] = 20;
    const merged = mergeShelf(phone, pad);
    expect(merged.membership).toEqual({ "scan:1": "bach", "scan:2": "scales" });
  });

  it("keeps a piece dragged back to the root there", () => {
    const filed = emptyShelf();
    filed.membership["scan:1"] = "bach";
    filed.at.membership["scan:1"] = 10;
    const unfiled = emptyShelf();
    unfiled.gone.membership["scan:1"] = 20;
    expect(mergeShelf(filed, unfiled).membership["scan:1"]).toBeUndefined();
  });

  it("takes one whole ordering per view rather than interleaving two", () => {
    const phone = emptyShelf();
    phone.order.root = ["a", "b", "c"];
    phone.at.order.root = 10;
    const pad = emptyShelf();
    pad.order.root = ["c", "b", "a"];
    pad.at.order.root = 20;
    pad.order.bach = ["x"];
    pad.at.order.bach = 5;
    const merged = mergeShelf(phone, pad);
    expect(merged.order.root).toEqual(["c", "b", "a"]);
    expect(merged.order.bach).toEqual(["x"]); // a view only one device sorted survives
  });

  it("breaks a cycle two devices created between them", () => {
    // Phone files A under B; iPad files B under A. Both are the newest word on their own
    // folder, so both survive — and the pair would belong to no root.
    const phone = withFolder("a", "A", 20, "b");
    phone.folders.b = folder("b", "B");
    phone.at.folders.b = 5;
    const pad = withFolder("b", "B", 21, "a");
    pad.folders.a = folder("a", "A");
    pad.at.folders.a = 5;

    const merged = mergeShelf(phone, pad);
    // Every folder must reach the root in a bounded walk.
    for (const id of Object.keys(merged.folders)) {
      const seen = new Set<string>([id]);
      let at = merged.folders[id].parentId;
      while (at != null && merged.folders[at]) {
        expect(seen.has(at)).toBe(false);
        seen.add(at);
        at = merged.folders[at].parentId;
      }
    }
  });

  it("never un-plants the sample sheet", () => {
    const seeded = { ...emptyShelf(), seeded: true };
    expect(mergeShelf(seeded, emptyShelf()).seeded).toBe(true);
    expect(mergeShelf(emptyShelf(), seeded).seeded).toBe(true);
  });

  it("carries the higher rev, so the next push is ahead of both", () => {
    const a = { ...emptyShelf(), rev: 4 };
    const b = { ...emptyShelf(), rev: 9 };
    expect(mergeShelf(a, b).rev).toBe(9);
  });
});

describe("mergeShelf convergence", () => {
  /** Two devices that disagreed about the result would push different documents at each
   *  other forever, so this is the property the whole sync rests on. */
  const phone = (): ShelfDoc => {
    const d = withFolder("a", "Bach", 30);
    d.folders.b = folder("b", "Scales");
    d.at.folders.b = 10;
    d.membership["scan:1"] = "a";
    d.at.membership["scan:1"] = 30;
    d.order.root = ["folder:a", "scan:1"];
    d.at.order.root = 12;
    d.titles["piece:pdmx:7"] = "Recital piece";
    d.at.titles["piece:pdmx:7"] = 40;
    d.gone.folders.c = 25;
    return d;
  };
  const pad = (): ShelfDoc => {
    const d = withFolder("a", "Bach (old)", 20);
    d.folders.c = folder("c", "Etudes");
    d.at.folders.c = 15;
    d.membership["scan:1"] = "c";
    d.at.membership["scan:1"] = 35;
    d.order.root = ["scan:1", "folder:a"];
    d.at.order.root = 50;
    d.gone.titles["piece:pdmx:7"] = 5;
    return d;
  };

  it("is symmetric", () => {
    expect(mergeShelf(phone(), pad())).toEqual(mergeShelf(pad(), phone()));
  });

  it("is idempotent", () => {
    const merged = mergeShelf(phone(), pad());
    expect(mergeShelf(merged, merged)).toEqual(merged);
    // …and re-merging either input changes nothing more, so the two devices stop talking.
    expect(shelfSignature(mergeShelf(merged, phone()))).toBe(shelfSignature(merged));
    expect(shelfSignature(mergeShelf(merged, pad()))).toBe(shelfSignature(merged));
  });

  it("settles on the later decision for every contested entry", () => {
    const merged = mergeShelf(phone(), pad());
    expect(merged.folders.a.name).toBe("Bach"); // renamed at 30 beats 20
    expect(merged.membership["scan:1"]).toBe("c"); // re-filed at 35 beats 30
    expect(merged.order.root).toEqual(["scan:1", "folder:a"]); // re-sorted at 50 beats 12
    expect(merged.titles["piece:pdmx:7"]).toBe("Recital piece"); // named at 40 beats cleared at 5
    expect(merged.folders.c).toBeUndefined(); // deleted at 25 beats created at 15
  });

  it("ties break on content, not on argument order", () => {
    const x = withFolder("a", "Aaa", 10);
    const y = withFolder("a", "Zzz", 10);
    expect(mergeShelf(x, y)).toEqual(mergeShelf(y, x));
  });

  it("prefers keeping an entry when an edit and a deletion land in the same instant", () => {
    const kept = withFolder("a", "Bach", 10);
    const dropped = emptyShelf();
    dropped.gone.folders.a = 10;
    expect(mergeShelf(kept, dropped).folders.a?.name).toBe("Bach");
    expect(mergeShelf(dropped, kept).folders.a?.name).toBe("Bach");
  });
});

describe("pruneShelf", () => {
  const now = 1_000_000_000_000;

  it("forgets graves past the TTL and keeps the rest", () => {
    const doc = emptyShelf();
    doc.gone.folders.old = now - GRAVE_TTL_MS - 1;
    doc.gone.folders.recent = now - 1000;
    const pruned = pruneShelf(doc, now);
    expect(pruned.gone.folders).toEqual({ recent: now - 1000 });
  });

  it("drops stamps whose entry is gone, so the maps can't outgrow the data", () => {
    const doc = withFolder("a", "Bach", 10);
    doc.at.folders.vanished = 20; // lost a merge; the folder itself is not here
    expect(Object.keys(pruneShelf(doc, now).at.folders)).toEqual(["a"]);
  });

  it("leaves a document with nothing to prune untouched", () => {
    const doc = withFolder("a", "Bach", now - 1000);
    expect(shelfSignature(pruneShelf(doc, now))).toBe(shelfSignature(doc));
  });
});
