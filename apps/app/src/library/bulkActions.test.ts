/**
 * The two batch actions with a rule the plan can't see: how much one Export may hold, and
 * what a ticked LOCKED folder actually covers.
 *
 * Runs in vitest's Node environment, so the stores degrade to in-memory and the only seams
 * that need stubbing are the two that touch the device — the scan reader and the share sheet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// scanCompose reaches pdf.js, which touches DOMMatrix at import time. Nothing here exercises
// an arranged scan, so the rasteriser is stubbed out rather than given a canvas.
vi.mock("./scanCompose.ts", () => ({ composeArrangedScan: vi.fn(async () => null) }));
vi.mock("../ui/share.ts", () => ({
  fileStem: (title: string) => title,
  shareOrSaveFile: vi.fn(async () => {}),
}));
// The one server call a Remove makes; nothing here has a network.
vi.mock("../api/community.ts", () => ({
  community: { removeRepertoire: vi.fn(async () => ({ ok: true })) },
}));

import { REQUEST_TIMEOUT_MS } from "../api/client.ts";
import { community } from "../api/community.ts";
import { shareOrSaveFile } from "../ui/share.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { FUNDAMENTALS_FOLDER_ID, useLibraryFolders } from "../state/useLibraryFolders.ts";
import { useImports, type SavedImport } from "../state/useImports.ts";
import { useGeneratedSheets, sheetDocKey, type SavedSheet } from "./generatedSheets.ts";
import { deleteSelection, exportSelection, planExportBatch, removeDoc } from "./bulkActions.ts";
import type { FundamentalsSheet } from "../scales/sheet.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import { planSelection } from "./selection.ts";

const MB = 1024 * 1024;

const spec = (title: string, rootName: string): FundamentalsSheet => ({
  title,
  instrumentId: "violin",
  bpm: 60,
  exercise: {
    family: "scales",
    rootName,
    typeId: "major",
    octaves: 1,
    startOctave: 3,
    direction: "up",
  },
});

const scan = (id: string, byteSize: number): SavedImport => ({
  id,
  kind: "pdf",
  title: id,
  source: "file",
  byteSize,
  pageCount: 40,
  intrinsicW: 612,
  intrinsicH: 792,
  addedAt: 0,
});

const scanDoc = (id: string, mb: number): LibraryDoc => ({
  key: `scan:${id}`,
  title: id,
  kind: "pdf",
  addedAt: 0,
  origin: "scan",
  scan: scan(id, mb * MB),
});

describe("planExportBatch", () => {
  it("stops before the batch outgrows the budget", () => {
    const docs = [scanDoc("a", 30), scanDoc("b", 30), scanDoc("c", 30), scanDoc("d", 30)];
    const { batch, overflow } = planExportBatch(docs, 100 * MB);
    expect(batch.map((d) => d.title)).toEqual(["a", "b", "c"]);
    expect(overflow.map((d) => d.title)).toEqual(["d"]);
  });

  it("always takes the first document, however big it is", () => {
    // One oversized scan is one transient copy — the same thing exporting it on its own has
    // always done. Refusing it would make a big sheet unexportable rather than un-batchable.
    const { batch, overflow } = planExportBatch([scanDoc("huge", 300)], 100 * MB);
    expect(batch).toHaveLength(1);
    expect(overflow).toHaveLength(0);
  });
});

describe("exportSelection", () => {
  beforeEach(() => {
    useImports.setState({ readBytes: async () => new Uint8Array(8) });
  });

  it("reads only as many scans as one share may hold, and says what is left", async () => {
    // Nothing reaches the OS until the loop has finished, so an uncapped run holds every
    // selected file alive at once: a board of IMSLP scans is hundreds of MB, the WebContent
    // process is killed part-way through, and the share sheet simply never appears.
    const docs = Array.from({ length: 25 }, (_, i) => scanDoc(`s${i}`, 20));
    const read: string[] = [];
    useImports.setState({
      readBytes: async (id: string) => {
        read.push(id);
        return new Uint8Array(8);
      },
    });
    const line = await exportSelection({
      folderIds: [],
      docs,
      directDocs: docs,
      exportable: docs,
      duplicable: [],
      count: docs.length,
    });
    expect(read).toHaveLength(5); // 5 × 20MB fills the 100MB budget
    expect(line).toBe("5 exported · 20 too large to send together");
  });

  describe("a piece whose server never answers", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("gives up on the fetch and shares the pinned copy instead", async () => {
      // A captive portal accepts the connection and says nothing, ever. The MusicXML
      // fetch is a raw one inside the export loop, so without a deadline of its own the
      // Export never reached the share sheet — and never reached the pinned copy that
      // was sitting on the device the whole time.
      vi.stubGlobal(
        "fetch",
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
          }),
      );
      useDownloads.setState({ pinnedXml: async () => "<score-partwise/>" });
      const doc: LibraryDoc = {
        key: "score:pdmx:1",
        title: "Minuet",
        kind: "score",
        addedAt: 0,
        origin: "download",
        score: {
          uid: "pdmx:1",
          source: "pdmx",
          ext_id: "1",
          title: "Minuet",
          composer: null,
          instrument: "violin",
          musicxml_url: "https://cdn.invalid/1.musicxml",
          kind: "musicxml",
        },
      };
      const pending = exportSelection({
        folderIds: [],
        docs: [doc],
        directDocs: [doc],
        exportable: [doc],
        duplicable: [],
        count: 1,
      });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await pending).toBe("1 exported");
      const shared = vi.mocked(shareOrSaveFile).mock.calls.at(-1)?.[0] as File;
      expect(shared.name).toBe("Minuet.musicxml");
      expect(await shared.text()).toBe("<score-partwise/>");
    });
  });
});

describe("deleteSelection", () => {
  beforeEach(() => {
    useLibraryFolders.setState({ membership: {}, order: {} });
    useGeneratedSheets.setState({ list: [], graves: {} });
  });

  it("leaves a locked folder's contents alone when the folder itself cannot go", async () => {
    // `useLibraryFolders.remove` refuses a locked folder, so ticking Fundamentals used to
    // destroy every sheet inside it, leave the folder on the board, and report both as
    // deleted. The folder survives, so what is filed under it survives with it.
    const sheet: SavedSheet = {
      id: "abc",
      addedAt: 1,
      sheet: spec("A minor", "A"),
    };
    useGeneratedSheets.setState({ list: [sheet], graves: {} });
    useLibraryFolders.setState({ membership: { [sheetDocKey("abc")]: FUNDAMENTALS_FOLDER_ID } });

    const doc: LibraryDoc = {
      key: sheetDocKey("abc"),
      title: "A minor",
      kind: "score",
      addedAt: 1,
      origin: "generated",
      sheet: sheet.sheet,
      score: {
        uid: "generated:abc",
        source: "generated",
        ext_id: "abc",
        title: "A minor",
        composer: null,
        instrument: "violin",
        musicxml_url: "https://generated.invalid/abc.musicxml",
        kind: "musicxml",
      },
    };
    const plan = planSelection({
      selected: [`folder:${FUNDAMENTALS_FOLDER_ID}`],
      docs: [doc],
      folders: useLibraryFolders.getState().folders,
      membership: useLibraryFolders.getState().membership,
    });
    expect(plan.docs).toHaveLength(1); // the sweep did pick the sheet up

    const line = await deleteSelection(plan, () => {});
    expect(useGeneratedSheets.getState().list.map((s) => s.id)).toEqual(["abc"]);
    expect(
      useLibraryFolders.getState().folders.some((f) => f.id === FUNDAMENTALS_FOLDER_ID),
    ).toBe(true);
    expect(line).toBe("2 couldn’t be deleted");
  });

  it("still deletes a sheet the player ticked directly", async () => {
    // Only the sweep a ticked folder performs is held back — the sheets themselves are the
    // player's, and deleting one from inside Fundamentals has to keep working.
    const sheet: SavedSheet = {
      id: "solo",
      addedAt: 1,
      sheet: spec("D major", "D"),
    };
    useGeneratedSheets.setState({ list: [sheet], graves: {} });
    useLibraryFolders.setState({ membership: { [sheetDocKey("solo")]: FUNDAMENTALS_FOLDER_ID } });
    const doc: LibraryDoc = {
      key: sheetDocKey("solo"),
      title: "D major",
      kind: "score",
      addedAt: 1,
      origin: "generated",
      sheet: sheet.sheet,
      score: {
        uid: "generated:solo",
        source: "generated",
        ext_id: "solo",
        title: "D major",
        composer: null,
        instrument: "violin",
        musicxml_url: "https://generated.invalid/solo.musicxml",
        kind: "musicxml",
      },
    };
    const line = await deleteSelection(
      {
        folderIds: [],
        docs: [doc],
        directDocs: [doc],
        exportable: [],
        duplicable: [],
        count: 1,
      },
      () => {},
    );
    expect(useGeneratedSheets.getState().list).toEqual([]);
    expect(line).toBe("1 deleted");
  });
});

describe("removeDoc", () => {
  it("drops the offline pin of a starred piece along with the star", async () => {
    // The merge folds a download onto the starred piece and only flags it, so this is one
    // tile. Removing the star alone left the pin: the next refresh rebuilt the same key
    // from downloads — back at the root, under the catalogue title, with the folder and
    // the name already stripped by the tail and a grave already pushed — and a second
    // Remove was needed for a tile "1 deleted" had just reported gone.
    useCommunityAuth.setState({ token: "t" });
    useDownloads.setState({
      list: [
        {
          source: "pdmx",
          ext_id: "x1",
          uid: "pdmx:x1",
          title: "Gavotte",
          musicxml_url: "https://api.invalid/library/pdmx/x1/musicxml",
        },
      ],
    });
    const doc: LibraryDoc = {
      key: "piece:pdmx:x1",
      title: "Gavotte",
      kind: "score",
      addedAt: 1,
      origin: "repertoire",
      repertoireId: 7,
      offline: true,
      score: {
        uid: "pdmx:x1",
        source: "pdmx",
        ext_id: "x1",
        title: "Gavotte",
        composer: null,
        instrument: "violin",
        musicxml_url: "https://api.invalid/library/pdmx/x1/musicxml",
        kind: "musicxml",
      },
    };
    expect(await removeDoc(doc, () => {}, false)).toBe(true);
    expect(community.removeRepertoire).toHaveBeenCalledWith("t", 7);
    expect(useDownloads.getState().isDownloaded("pdmx:x1")).toBe(false);
  });
});
