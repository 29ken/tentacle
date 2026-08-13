import { describe, expect, it } from "vitest";
import { FUNDAMENTALS_FOLDER_ID, useLibraryFolders } from "../state/useLibraryFolders.ts";
import { sheetDocKey } from "./generatedSheets.ts";
import { mergeLibraryDocs } from "./libraryDocs.ts";
import { sheetId, type FundamentalsSheet } from "../scales/sheet.ts";

const sheet: FundamentalsSheet = {
  title: "A minor scale",
  bpm: 72,
  instrumentId: "violin",
  exercise: { family: "scales", rootName: "A", typeId: "aeolian", octaves: 1, startOctave: 4, direction: "up" },
};

describe("the built-in Fundamentals folder", () => {
  it("is there before anything has been generated", () => {
    const folder = useLibraryFolders.getState().folders.find((f) => f.id === FUNDAMENTALS_FOLDER_ID);
    expect(folder?.name).toBe("Fundamentals");
  });

  it("is locked, and refuses to be deleted", () => {
    const folders = useLibraryFolders.getState();
    expect(folders.folders.find((f) => f.id === FUNDAMENTALS_FOLDER_ID)?.locked).toBe(true);
    folders.remove(FUNDAMENTALS_FOLDER_ID);
    expect(
      useLibraryFolders.getState().folders.some((f) => f.id === FUNDAMENTALS_FOLDER_ID),
    ).toBe(true);
  });

  it("still lets ordinary folders be deleted", () => {
    const made = useLibraryFolders.getState().create("Scratch");
    useLibraryFolders.getState().remove(made.id);
    expect(useLibraryFolders.getState().folders.some((f) => f.id === made.id)).toBe(false);
  });
});

describe("sheetDocKey", () => {
  it("is the key the merged document list actually files a sheet under", () => {
    // If these drift, a saved sheet is assigned to Fundamentals under a key no document
    // has, and it silently appears in the root grid instead — the exact thing the folder
    // exists to prevent.
    const id = sheetId(sheet);
    const [doc] = mergeLibraryDocs({
      scans: [],
      imports: [],
      repertoire: [],
      downloads: [],
      generated: [{ id, sheet, addedAt: 1 }],
    });
    expect(doc.key).toBe(sheetDocKey(id));
  });
});
