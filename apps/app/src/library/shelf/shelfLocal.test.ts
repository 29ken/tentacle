/**
 * The round trip between the stores and the document that travels.
 *
 * `localShelf` reads four stores into one document and `applyShelf` writes an agreed one
 * back. If those two disagree about any field, a device applies a merge and then hands
 * back something subtly different on its next push — which the other device sees as a
 * change worth answering, and the two never stop talking. So the property worth pinning
 * is that applying a document and reading it straight back is the identity.
 *
 * localStorage is absent under vitest, so every store degrades to in-memory — which is
 * fine here: this is about what the translation carries, not about persistence.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { useDocTitles } from "../../state/useDocTitles.ts";
import { FUNDAMENTALS_FOLDER_ID, useLibraryFolders } from "../../state/useLibraryFolders.ts";
import { useGeneratedSheets } from "../generatedSheets.ts";
import { emptyShelf, parseShelf, serializeShelf, type ShelfDoc } from "./shelfDoc.ts";
import { applyShelf, localShelf } from "./shelfLocal.ts";
import { mergeShelf, shelfSignature } from "./shelfMerge.ts";

/** A shelf with something in every slice, so nothing can be dropped unnoticed. */
function full(): ShelfDoc {
  const doc = emptyShelf();
  doc.rev = 12;
  doc.folders.bach = { id: "bach", name: "Bach", color: "red", favorite: true, createdAt: 100 };
  doc.folders.sonatas = { id: "sonatas", name: "Sonatas", color: "blue", parentId: "bach", createdAt: 110 };
  doc.at.folders = { bach: 200, sonatas: 210 };
  doc.gone.folders = { deleted: 190 };

  doc.membership = { "scan:abc": "bach", "piece:pdmx:7": "sonatas" };
  doc.at.membership = { "scan:abc": 220, "piece:pdmx:7": 230 };
  doc.gone.membership = { "scan:old": 180 };

  doc.order = { root: ["folder:bach", "scan:abc"], bach: ["folder:sonatas"] };
  doc.at.order = { root: 240, bach: 250 };

  doc.titles = { "piece:pdmx:7": "Recital piece" };
  doc.at.titles = { "piece:pdmx:7": 260 };
  doc.gone.titles = { "piece:pdmx:9": 170 };

  doc.sheets.s1 = {
    id: "s1",
    addedAt: 300,
    updatedAt: 310,
    sheet: {
      title: "A minor scale",
      bpm: 72,
      instrumentId: "violin",
      exercise: {
        family: "scales",
        rootName: "A",
        typeId: "aeolian",
        octaves: 1,
        startOctave: 3,
        direction: "up",
      },
    },
  };
  doc.at.sheets = { s1: 310 };
  doc.gone.sheets = { s0: 160 };

  doc.pieces["scan:abc"] = {
    key: "scan:abc",
    kind: "pdf",
    title: "Partita",
    composer: "Bach",
    addedAt: 320,
  };
  doc.at.pieces = { "scan:abc": 320 };
  doc.gone.pieces = { "scan:gone": 150 };

  doc.seeded = true;
  return doc;
}

describe("localShelf / applyShelf", () => {
  beforeEach(() => {
    useLibraryFolders.setState({
      folders: [],
      membership: {},
      order: {},
      stamps: { folders: {}, membership: {}, order: {} },
      graves: { folders: {}, membership: {}, order: {} },
    });
    useDocTitles.setState({ titles: {}, stamps: {}, graves: {} });
    useGeneratedSheets.setState({ list: [], graves: {} });
  });

  it("reads back exactly what was applied", () => {
    const doc = full();
    applyShelf(doc);
    const read = localShelf();

    // The built-in Fundamentals folder is always put back, so compare against a document
    // that expects it — everything else must survive untouched.
    expect(read.folders.bach).toEqual(doc.folders.bach);
    expect(read.folders.sonatas).toEqual(doc.folders.sonatas);
    expect(read.membership).toEqual(doc.membership);
    expect(read.order).toEqual(doc.order);
    expect(read.titles).toEqual(doc.titles);
    expect(read.sheets).toEqual(doc.sheets);
    expect(read.pieces).toEqual(doc.pieces);
    expect(read.seeded).toBe(true);
    expect(read.rev).toBe(12);
  });

  it("carries every stamp and every grave", () => {
    const doc = full();
    applyShelf(doc);
    const read = localShelf();
    for (const slice of ["membership", "order", "titles", "sheets", "pieces"] as const) {
      expect(read.at[slice]).toEqual(doc.at[slice]);
      expect(read.gone[slice]).toEqual(doc.gone[slice]);
    }
    // Folders gain the built-in one, whose stamp falls back to its createdAt of 0.
    expect(read.at.folders.bach).toBe(200);
    expect(read.at.folders.sonatas).toBe(210);
    expect(read.gone.folders).toEqual(doc.gone.folders);
  });

  it("keeps a re-saved sheet's stamp across the wire", () => {
    const doc = full();
    // What comes back from the account is the document as PARSED, not the one this process
    // built. A `updatedAt` lost in `normalizeShelf` reads as a sheet nobody ever re-saved,
    // so this device then advertises a stamp older than the copy it just beat and the next
    // merge hands the stale sheet back.
    applyShelf(parseShelf(serializeShelf(doc)));
    expect(localShelf().at.sheets).toEqual(doc.at.sheets);
  });

  it("settles: applying a merge leaves nothing more to say", () => {
    applyShelf(full());
    const mine = localShelf();
    const theirs = emptyShelf();
    theirs.folders.theirs = { id: "theirs", name: "Theirs", color: "green", createdAt: 400 };
    theirs.at.folders.theirs = 400;

    const merged = mergeShelf(mine, theirs);
    applyShelf(merged);
    // Reading back must reproduce the merge, or the next push would look like a change
    // and the other device would answer it, forever.
    expect(shelfSignature(localShelf())).toBe(shelfSignature(merged));
  });

  it("never drops the built-in Fundamentals folder, whatever the account says", () => {
    applyShelf(emptyShelf());
    const f = useLibraryFolders.getState().folders.find((x) => x.id === FUNDAMENTALS_FOLDER_ID);
    expect(f?.locked).toBe(true);
  });
});
