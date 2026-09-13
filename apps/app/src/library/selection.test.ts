import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { LibraryDoc } from "./libraryDocs.ts";
import {
  allSelected,
  canDuplicate,
  canExport,
  copyName,
  STORABLE_SCAN_ID,
  copyScanId,
  folderSubtree,
  planSelection,
  resultLine,
  toggleSelected,
} from "./selection.ts";

/** A scan (local bytes — the one kind that can be duplicated). */
const scan = (id: string, title = id): LibraryDoc => ({
  key: `scan:${id}`,
  title,
  kind: "pdf",
  addedAt: 0,
  origin: "scan",
  // Only the fields the selection layer reads matter here.
  scan: { id } as LibraryDoc["scan"],
});

/** A MusicXML-backed piece (exportable, never duplicable). */
const piece = (id: string, origin: LibraryDoc["origin"] = "repertoire"): LibraryDoc => ({
  key: `piece:pdmx:${id}`,
  title: id,
  kind: "score",
  addedAt: 0,
  origin,
  score: { uid: id, musicxml_url: `/scores/${id}.musicxml` } as LibraryDoc["score"],
});

//  bach/            (root)
//    ├── slow/      (nested)
//    │     └── air
//    └── minuet
//  loose            (root, no folder)
const folders = [{ id: "bach" }, { id: "slow", parentId: "bach" }, { id: "other" }];
const docs = [scan("air"), scan("minuet"), piece("loose"), piece("elsewhere")];
const membership: Record<string, string> = {
  "scan:air": "slow",
  "scan:minuet": "bach",
  "piece:pdmx:elsewhere": "other",
};

const plan = (selected: string[]) => planSelection({ selected, docs, folders, membership });

describe("toggleSelected", () => {
  it("ticks an item, then unticks it", () => {
    expect(toggleSelected([], "a")).toEqual(["a"]);
    expect(toggleSelected(["a", "b"], "a")).toEqual(["b"]);
  });

  it("keeps tick order, so the newest tick is last", () => {
    expect(toggleSelected(["a"], "b")).toEqual(["a", "b"]);
  });
});

describe("allSelected", () => {
  it("is true only when every visible tile is ticked", () => {
    expect(allSelected(["a", "b"], ["a", "b"])).toBe(true);
    expect(allSelected(["a"], ["a", "b"])).toBe(false);
  });

  it("is false for an empty view — there is nothing to deselect", () => {
    expect(allSelected([], [])).toBe(false);
  });

  it("ignores extra ticks from elsewhere (a filtered-out tile stays selected)", () => {
    expect(allSelected(["a", "b", "z"], ["a", "b"])).toBe(true);
  });
});

describe("folderSubtree", () => {
  it("covers a ticked folder and its descendants", () => {
    expect([...folderSubtree(folders, ["bach"])].sort()).toEqual(["bach", "slow"]);
  });

  it("leaves unrelated folders out", () => {
    expect([...folderSubtree(folders, ["other"])]).toEqual(["other"]);
  });

  it("is empty when nothing is ticked", () => {
    expect(folderSubtree(folders, []).size).toBe(0);
  });

  it("terminates on a corrupted (cyclic) store rather than hanging", () => {
    const cyclic = [
      { id: "a", parentId: "b" },
      { id: "b", parentId: "a" },
    ];
    expect([...folderSubtree(cyclic, ["a"])].sort()).toEqual(["a", "b"]);
  });
});

describe("planSelection", () => {
  it("resolves directly-ticked documents", () => {
    const p = plan(["scan:air", "piece:pdmx:loose"]);
    expect(p.docs.map((d) => d.key)).toEqual(["scan:air", "piece:pdmx:loose"]);
    expect(p.folderIds).toEqual([]);
    expect(p.count).toBe(2);
  });

  it("sweeps in everything under a ticked folder, at any depth", () => {
    const p = plan(["folder:bach"]);
    expect(p.folderIds).toEqual(["bach"]);
    // minuet is filed in bach, air is one level further down in bach/slow.
    expect(p.docs.map((d) => d.key).sort()).toEqual(["scan:air", "scan:minuet"]);
    // The folder is the one ticked tile — its contents aren't counted as ticks.
    expect(p.count).toBe(1);
  });

  it("counts a document once when it and its folder are both ticked", () => {
    const p = plan(["scan:minuet", "folder:bach"]);
    expect(p.docs.map((d) => d.key)).toEqual(["scan:minuet", "scan:air"]);
    expect(p.count).toBe(2);
  });

  it("drops ids that no longer resolve instead of counting them", () => {
    const p = plan(["scan:gone", "folder:deleted", "scan:air"]);
    expect(p.docs.map((d) => d.key)).toEqual(["scan:air"]);
    expect(p.folderIds).toEqual([]);
    expect(p.count).toBe(1);
  });

  it("splits the selection by what each action can actually do", () => {
    const p = plan(["scan:air", "piece:pdmx:loose"]);
    expect(p.exportable.map((d) => d.key)).toEqual(["scan:air", "piece:pdmx:loose"]);
    expect(p.duplicable.map((d) => d.key)).toEqual(["scan:air"]);
  });

  it("keeps directDocs free of folder contents (they delete differently)", () => {
    const p = plan(["folder:bach", "piece:pdmx:loose"]);
    expect(p.directDocs.map((d) => d.key)).toEqual(["piece:pdmx:loose"]);
  });
});

describe("capabilities", () => {
  it("only duplicates locally-owned scans", () => {
    expect(canDuplicate(scan("a"))).toBe(true);
    expect(canDuplicate(piece("a", "import"))).toBe(false);
    expect(canDuplicate(piece("a", "download"))).toBe(false);
  });

  it("exports anything with a file behind it", () => {
    expect(canExport(scan("a"))).toBe(true);
    expect(canExport(piece("a"))).toBe(true);
    expect(canExport({ ...scan("a"), scan: undefined })).toBe(false);
    expect(canExport({ ...piece("a"), score: undefined })).toBe(false);
  });
});

describe("copyName", () => {
  it("appends 'copy' to a free name", () => {
    expect(copyName("Air", [])).toBe("Air copy");
  });

  it("numbers a run of duplicates the way Finder does", () => {
    expect(copyName("Air", ["Air copy"])).toBe("Air copy 2");
    expect(copyName("Air", ["Air copy", "Air copy 2"])).toBe("Air copy 3");
  });

  it("skips a gap rather than reusing a taken number", () => {
    expect(copyName("Air", ["Air copy", "Air copy 3"])).toBe("Air copy 2");
  });
});

describe("copyScanId", () => {
  it("derives a free id off the original's content hash", () => {
    expect(copyScanId("abc", () => false)).toBe("abc-copy");
  });

  it("keeps going while the derived ids are taken", () => {
    const taken = new Set(["abc-copy", "abc-copy2"]);
    expect(copyScanId("abc", (id) => taken.has(id))).toBe("abc-copy3");
  });

  it("derives an id the account will store", () => {
    // The server admits a content hash and exactly this derived shape; anything else is a
    // 400 on every sweep and a copy that never reaches the account.
    const hash = "a".repeat(64);
    const taken = new Set([`${hash}-copy`, `${hash}-copy2`]);
    for (const id of [copyScanId(hash, () => false), copyScanId(hash, (c) => taken.has(c))]) {
      expect(id).toMatch(STORABLE_SCAN_ID);
    }
    // The mirror is the server's own pattern, verbatim.
    const server = readFileSync(new URL("../../../server/app/library/api.py", import.meta.url), "utf8");
    const m = /_SCAN_ID = re\.compile\(r"([^"]+)"\)/.exec(server);
    expect(m).not.toBeNull();
    expect(m![1].replace("(?:", "(?:")).toBe(STORABLE_SCAN_ID.source);
  });
});

describe("resultLine", () => {
  it("drops the empty halves", () => {
    expect(resultLine([[3, "duplicated"], [0, "skipped"]])).toBe("3 duplicated");
  });

  it("joins what actually happened", () => {
    expect(resultLine([[3, "exported"], [1, "skipped"]])).toBe("3 exported · 1 skipped");
  });

  it("is empty when nothing happened at all", () => {
    expect(resultLine([[0, "deleted"]])).toBe("");
  });
});
