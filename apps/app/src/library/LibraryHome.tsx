import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { useLibraryDocs, type LibraryDoc } from "./useLibraryDocs.ts";
import { captureFile } from "./importCapture.ts";
import { askSheetName, defaultSheetName } from "./nameOnSave.ts";
import { ROOT_TARGET } from "./dragToFolder.ts";
import { libraryHoldCopy, useLibraryHold } from "./syncHold.ts";
import { coverSourceFor } from "./covers.ts";
import { PageCover } from "./PageCover.tsx";
import { liveParentId } from "./folderNest.ts";
import { useFolderDrag, type DragItem } from "./useFolderDrag.ts";
import {
  deleteSelection,
  duplicateSelection,
  exportSelection,
  removeDoc,
  renameDoc,
} from "./bulkActions.ts";
import { allSelected, planSelection, toggleSelected } from "./selection.ts";
import { applyOrder, folderIdOf, folderItemId, moveWithin, orderScope } from "./libraryOrder.ts";
import {
  FOLDER_COLORS,
  FUNDAMENTALS_FOLDER_ID,
  useLibraryFolders,
  type FolderColor,
  type LibraryFolder,
} from "../state/useLibraryFolders.ts";
import { useLibraryView, type LibraryView } from "../state/useLibraryView.ts";
import { useReaderSession } from "../state/useReaderSession.ts";
import { sheetToScore, useGeneratedSheets } from "./generatedSheets.ts";
import type { FundamentalsSheet } from "../scales/sheet.ts";
import { useLibrarySession } from "./useLibrarySession.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { BookIcon, SearchIcon, StarIcon, TargetIcon } from "../ui/icons.tsx";
import { track } from "../analytics/track.ts";
import { accountHasScan, pullScan } from "./shelf/scanSync.ts";
import { answerAgeHold } from "./shelf/shelfSync.ts";
import { libraryDialogCopy } from "./dialogCopy.ts";
import { appLocale } from "../i18n.ts";
import { useTf } from "../i18n.ts";

/** The confirmation copy for the active locale. Read per call rather than once at
 *  module load: the player can change language while the Library is open. */
const copy = () => libraryDialogCopy(appLocale());

// The search / import screen is now reached from "+ New" — lazy so the grid is the
// light default and the search bundle only loads when someone goes to add music.
const LibrarySearch = lazy(() =>
  import("./LibrarySearch.tsx").then((m) => ({ default: m.LibrarySearch })),
);
// Opening a MusicXML document reuses the existing detail hub (play / grade / download).
// The fundamentals generator. Lazy: it pulls OSMD for its live preview, and most
// library sessions never open it.
const FundamentalsBuilder = lazy(() =>
  import("../scales/FundamentalsBuilder.tsx").then((m) => ({ default: m.FundamentalsBuilder })),
);
const LibraryDetail = lazy(() =>
  import("./LibraryDetail.tsx").then((m) => ({ default: m.LibraryDetail })),
);
// A scanned PDF opens in the pdf.js reader — heavy, so lazy like everywhere else.
const PdfReader = lazy(() => import("./PdfReader.tsx").then((m) => ({ default: m.PdfReader })));
// The camera scanner pulls in the whole warp / PDF-encode pipeline, so lazy-load it too —
// it only loads when someone taps "Scan a page" on the picker.
const ScanCapture = lazy(() =>
  import("./scan/ScanCapture.tsx").then((m) => ({ default: m.ScanCapture })),
);

interface LibraryHomeProps {
  onPractice: (score: LibraryScore, mode: ScoreMode) => void;
}

/** One tile in the grid. Folders and documents share a single hand-sortable sequence,
 *  keyed by the same item ids the stored order uses (see libraryOrder.ts). */
type GridItem =
  | { id: string; kind: "folder"; folder: LibraryFolder }
  | { id: string; kind: "doc"; doc: LibraryDoc };

/**
 * The Library tab — a GoodNotes-style home for the player's saved sheet music:
 * folders and documents in one grid. Tapping a folder drills in; tapping a document
 * opens it (a scan in the PDF reader, a MusicXML score in LibraryDetail). Everything you can
 * ADD hangs off one floating + in the bottom-right corner: "New folder" makes a folder,
 * "New music" opens the picker that asks how you want to add (search the catalogue, import a
 * file, or scan a paper page) and then the matching screen. Folders are a local organisation
 * layer (see useLibraryFolders); a document can be filed into one without moving the underlying file.
 *
 * Folders and documents share ONE hand-sortable sequence rather than sitting in separate
 * bands, so a folder can live between two scores — press and hold any tile to drag it
 * where you want it. Dropping onto the middle of a folder files the dragged tile into it
 * instead — a document is shelved there, a folder nests inside it (see folderNest.ts);
 * the order is persisted per view (see libraryOrder.ts).
 *
 * The same items draw two ways — the board of covers, or a compact one-per-row list (see
 * useLibraryView; the toggle sits beside "Select"). It is one sequence and one set of
 * gestures either way: the list is the board's tiles re-shaped by CSS, so a drag files and
 * re-sorts exactly as it does on the board.
 *
 * "Select", to the left of that toggle, turns the grid into checkboxes the way iOS Files
 * does: a circle on the left of every folder and document, tap anywhere on a tile to tick
 * it, and a bar along the bottom that exports, duplicates or deletes the whole tick list at
 * once. A ticked folder stands for everything inside it (see selection.ts for that rule,
 * bulkActions.ts for what each action does).
 */
export function LibraryHome({ onPractice }: LibraryHomeProps) {
  const tf = useTf();
  const hold = useLibraryHold();
  const { docs, loading, refresh } = useLibraryDocs();
  const folders = useLibraryFolders((s) => s.folders);
  const membership = useLibraryFolders((s) => s.membership);
  const order = useLibraryFolders((s) => s.order);
  const createFolder = useLibraryFolders((s) => s.create);
  const assign = useLibraryFolders((s) => s.assign);
  const moveFolder = useLibraryFolders((s) => s.moveFolder);
  const reorder = useLibraryFolders((s) => s.reorder);
  // Board of covers, or the compact one-per-row list — a saved, device-local preference.
  const view = useLibraryView((s) => s.view);
  const setView = useLibraryView((s) => s.setView);

  // Which folder is open (null = the library root, showing folders + loose docs).
  const [folderId, setFolderId] = useState<string | null>(null);
  // "+ New Music" overlay: null = the grid, "choose" = the how-to-add picker, "search" =
  // the catalogue search / import screen. The picker lets you fork to import a file first.
  const [newMode, setNewMode] = useState<null | "choose" | "search" | "fundamentals">(null);
  // A piece detail is open inside the search screen. It brings its own back button,
  // so the search bar's would be a second one — hide ours while it's up.
  const [searchDetail, setSearchDetail] = useState(false);
  // Direct file import from the "+ New Music" picker (MusicXML → gradeable piece, PDF → reader).
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importAdded, setImportAdded] = useState<string | null>(null);
  // "Scan a page" from the "+ New Music" picker → the camera / crop capture flow.
  const [scanning, setScanning] = useState(false);
  // A MusicXML document opened into the detail hub. Module-scoped (useLibrarySession)
  // rather than component state: opening "Play along live" unmounts this whole tab, and
  // the play screen's Back has to land back on the piece, not on the grid.
  // The open card menu ("folder:<id>" | "doc:<key>"), and the move-to-folder target.
  const [menu, setMenu] = useState<string | null>(null);
  const [moving, setMoving] = useState<LibraryDoc | null>(null);
  const [query, setQuery] = useState("");
  // The floating + at the bottom right is open, showing "New folder" / "New music".
  const [addOpen, setAddOpen] = useState(false);
  // A piece whose pages are being pulled down from the account right now (its doc key).
  // A scan is megabytes, so the tap has to say something is happening or it reads as dead.
  const [fetching, setFetching] = useState<string | null>(null);

  // --- Multi-select ("Select" in the header) -----------------------------------------
  // The tick list holds the same grid item ids as the order and drag layers (a doc key, or
  // `folder:<id>`), so nothing else has to learn a second identity for a tile.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // Which bulk action is running, and the one-line result of the last one ("3 duplicated").
  const [bulkBusy, setBulkBusy] = useState<null | "export" | "duplicate" | "delete">(null);
  const [bulkNote, setBulkNote] = useState<string | null>(null);

  // Scanned-PDF reader lives in the module store so a tab bounce doesn't drop it.
  const reading = useReaderSession((s) => s.open);
  const openReader = useReaderSession((s) => s.openReader);
  const closeReader = useReaderSession((s) => s.closeReader);
  // …and so does the open MusicXML piece, for the same reason (see useLibrarySession).
  const detail = useLibrarySession((s) => s.detail);
  const openDetail = useLibrarySession((s) => s.openDetail);
  const closeDetail = useLibrarySession((s) => s.closeDetail);

  // A deleted folder shouldn't strand us inside it.
  useEffect(() => {
    if (folderId && !folders.some((f) => f.id === folderId)) setFolderId(null);
  }, [folderId, folders]);

  // Where each document lives — treat a membership pointing at a since-deleted folder
  // as root, so nothing goes invisible.
  const folderOf = (doc: LibraryDoc): string | null => {
    const id = membership[doc.key];
    return id && folders.some((f) => f.id === id) ? id : null;
  };
  // …and where each folder lives (folders nest — same stale-link-reads-as-root rule).
  const parentOf = (f: LibraryFolder): string | null => liveParentId(folders, f);

  // The open folder, and the view one level up — where the "←" breadcrumb navigates,
  // and where a tile dropped on it is filed.
  const current = folderId ? folders.find((f) => f.id === folderId) ?? null : null;
  const upId = current ? parentOf(current) : null;

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs) {
      const id = membership[d.key];
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    }
    // Subfolders count as items too — the tile's badge says what's inside it, not just
    // how many documents.
    for (const f of folders) {
      const p = liveParentId(folders, f);
      if (p) m.set(p, (m.get(p) ?? 0) + 1);
    }
    return m;
  }, [docs, membership, folders]);

  const q = query.trim().toLowerCase();
  const matches = (text: string | null | undefined) => !q || (text ?? "").toLowerCase().includes(q);

  // One sequence for the whole view: folders and documents interleaved in whatever order
  // the user dragged them into. Until the view has been sorted by hand the natural order
  // stands — folders (favourites first), then documents newest-first. Each view — the
  // root and every folder — keeps its own order, and lists its own child folders.
  const scope = orderScope(folderId);
  const { entries, orderedIds } = useMemo(() => {
    const byId = new Map<string, GridItem>();
    const natural: string[] = [];
    const sorted = folders
      .filter((f) => parentOf(f) === folderId)
      .sort(
        (a, b) => Number(b.favorite ?? false) - Number(a.favorite ?? false) || a.createdAt - b.createdAt,
      );
    for (const folder of sorted) {
      const id = folderItemId(folder.id);
      byId.set(id, { id, kind: "folder", folder });
      natural.push(id);
    }
    for (const doc of docs) {
      if (folderOf(doc) !== folderId) continue;
      byId.set(doc.key, { id: doc.key, kind: "doc", doc });
      natural.push(doc.key);
    }
    return { entries: byId, orderedIds: applyOrder(natural, order[scope]) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, folders, membership, folderId, order, scope]);

  // The filter narrows what's on screen but never the stored order — so a drag while
  // filtering is spliced back into the full sequence (see moveWithin).
  const items = useMemo(
    () =>
      orderedIds
        // applyOrder only ever returns ids it was given, so every lookup resolves.
        .map((id) => entries.get(id)!)
        .filter((item) =>
          item.kind === "folder" ? matches(item.folder.name) : matches(item.doc.title) || matches(item.doc.composer),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orderedIds, entries, q],
  );
  const itemIds = useMemo(() => items.map((i) => i.id), [items]);

  // Press and hold a tile to drag it: onto the middle of a folder to file it there — a
  // document is shelved, a folder nests (or onto the "←" breadcrumb, registered as the
  // root target, to move it up a level) — or anywhere else in the grid to re-sort it.
  const drag = useFolderDrag(
    itemIds,
    {
      onFile: (itemId, targetId) => {
        const dest = targetId === ROOT_TARGET ? upId : folderIdOf(targetId);
        const draggedFolder = folderIdOf(itemId);
        if (draggedFolder) moveFolder(draggedFolder, dest);
        else assign(itemId, dest);
      },
      onReorder: (itemId, index) => reorder(scope, moveWithin(orderedIds, itemIds, itemId, index)),
    },
    // Rows stack downward, so a drop lands above or below the row under the finger —
    // not left or right of it, the way the board's covers read.
    view === "list" ? "list" : "grid",
  );
  const setRootTarget = useCallback(
    (n: HTMLElement | null) => drag.setTarget(ROOT_TARGET, n),
    [drag.setTarget],
  );

  // Drilling into (or out of) a folder shows a different set of tiles, so the ticks from
  // the view you left would be invisible but still counted — drop them.
  useEffect(() => {
    setSelected([]);
    setBulkNote(null);
  }, [folderId]);

  // What the ticks resolve to once folders are expanded: the documents covered, and which
  // of them each action can actually take (see selection.ts).
  const plan = useMemo(
    () => planSelection({ selected, docs, folders, membership }),
    [selected, docs, folders, membership],
  );
  const everythingTicked = allSelected(selected, itemIds);
  const canDuplicateAny = plan.folderIds.length > 0 || plan.duplicable.length > 0;

  const beginSelect = () => {
    setMenu(null); // an open ⋯ menu belongs to the mode we're leaving
    setAddOpen(false); // …and so does the + menu, which select mode hides
    setBulkNote(null);
    setSelecting(true);
  };
  const endSelect = () => {
    setSelecting(false);
    setSelected([]);
    setBulkNote(null);
  };
  const toggleItem = (itemId: string) => {
    setBulkNote(null); // a fresh tick means the last run's result is stale
    setSelected((s) => toggleSelected(s, itemId));
  };

  // One at a time, and the tick list is cleared after — a batch that already ran shouldn't
  // still be armed. Select mode stays on so the result line is readable and more can follow.
  const runBulk = async (kind: "export" | "duplicate" | "delete", run: () => Promise<string>) => {
    setBulkBusy(kind);
    try {
      const note = await run();
      setSelected([]);
      setBulkNote(note || null);
    } catch (e) {
      setBulkNote((e as Error).message || "That didn't work");
    } finally {
      setBulkBusy(null);
    }
  };

  const onBulkDelete = () => {
    const nFolders = plan.folderIds.length;
    const nDocs = plan.docs.length;
    const c = copy();
    const parts = [
      nFolders ? c.countFolders(nFolders) : "",
      nDocs ? c.countDocs(nDocs) : "",
    ].filter(Boolean);
    // Say out loud that a folder takes its contents with it — this is the one place in the
    // library where that happens (the ⋯ menu's "Delete folder" moves them up a level).
    if (!window.confirm(c.deleteSelection(c.join(parts), nFolders > 0))) return;
    void runBulk("delete", () => deleteSelection(plan, refresh));
  };

  const openDoc = (doc: LibraryDoc) => {
    setMenu(null);
    // The account knows this piece, but this device does not hold its pages. If the
    // account has them stored, fetch them and open — the id is a hash of the file, so what
    // arrives lands on this exact tile with its folder, its name and its annotations
    // already waiting. If it doesn't, the file is still only on the device that imported
    // it, and saying so is better than a reader with no pages in it.
    if (doc.elsewhere) {
      const scanId = doc.scan?.id;
      if (!scanId || !accountHasScan(scanId)) {
        window.alert(copy().notSentFromOtherDevice(doc.title));
        return;
      }
      setFetching(doc.key);
      void pullScan(scanId)
        .then((ok) => {
          if (ok) refresh();
          else window.alert(copy().downloadFailed(doc.title));
        })
        .finally(() => setFetching(null));
      return;
    }
    if (doc.kind === "pdf" && doc.scan) {
      openReader(doc.scan);
    } else if (doc.score) {
      track("piece_opened", { source: doc.score.source, from: "library" });
      openDetail(doc.score);
    }
  };

  const onNewFolder = () => {
    const name = window.prompt(copy().nameFolder);
    if (name && name.trim()) createFolder(name);
  };

  // A piece is the player's to label, the way a folder is — same prompt, same feel. What
  // renaming actually writes depends on where the piece lives (see bulkActions.renameDoc).
  const onRenameDoc = (doc: LibraryDoc) => {
    const name = window.prompt(copy().renameDoc, doc.title);
    if (name != null) renameDoc(doc, name);
  };

  // "Import a file" on the "+ New Music" picker. One capture, routed by content (same as
  // LibrarySearch's importer): a PDF is pinned locally and opened straight in the reader; a
  // MusicXML/.mxl goes to the server and becomes a gradeable piece in the grid.
  const onImportPick = async (file: File | undefined) => {
    if (!file) return;
    // Named BEFORE the import runs, while the player is still standing here: the title is
    // an INPUT to the capture, so there is nothing to write back afterwards and nothing
    // to undo if the file turns out not to be a score at all. See library/nameOnSave.ts.
    const title = askSheetName(defaultSheetName(file.name));
    setImporting(true);
    setImportError(null);
    setImportAdded(null);
    try {
      const { pdfMeta } = await import("./pdfjs.ts");
      const res = await captureFile(file, { title, source: "file" }, pdfMeta);
      if (res.error) {
        setImportError(res.error);
      } else if (res.savedImport) {
        setNewMode(null); // leave the add flow so the grid's reader overlay can show
        refresh();
        openReader(res.savedImport);
      } else if (res.score) {
        setImportAdded(res.score.title);
        refresh(); // now a saved piece — surface it in the grid behind the confirmation
      }
    } catch (e) {
      setImportError((e as Error).message);
    } finally {
      setImporting(false);
      if (importInputRef.current) importInputRef.current.value = ""; // re-picking must re-fire
    }
  };

  // --- "Fundamentals": generate a sheet, save it, read it ------------------------
  // The save is what makes the generated exercise a document: it pins the MusicXML and
  // files it in the grid, then opens the reader — which is where Play along lives, so
  // performing it comes AFTER generating it rather than being a button on the picker.
  const [savingSheet, setSavingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const onSaveSheet = async (sheet: FundamentalsSheet) => {
    // A generated sheet is named before it is stored, like any other save. Its own
    // systematic name ("A minor scale") is the preset; the title is a plain field of the
    // spec and the id is content-addressed WITHOUT it, so naming it here is free.
    const title = askSheetName(sheet.title);
    setSavingSheet(true);
    setSheetError(null);
    try {
      const saved = await useGeneratedSheets.getState().add({ ...sheet, title });
      if (!saved) {
        // Never report a save we could not make — the reader would open on nothing.
        setSheetError("Couldn't save this sheet on this device. Free up some space and try again.");
        return;
      }
      setNewMode(null);
      refresh();
      openDetail(sheetToScore(saved));
    } finally {
      setSavingSheet(false);
    }
  };

  // --- "+ New Music": choose how to add, then the search / import screen ------------
  if (newMode) {
    const backToLibrary = () => {
      setNewMode(null);
      setImportError(null);
      setImportAdded(null);
      refresh(); // a fresh import / saved piece should show up in the grid
    };
    return (
      <div className="library-new">
        {!(newMode === "search" && searchDetail) && (
          <div className="library-new-bar">
            {/* From search, step back to the picker; from the picker, out to the library. */}
            <button
              className="text-btn"
              onClick={() => (newMode === "search" ? setNewMode("choose") : backToLibrary())}
            >
              ← {newMode === "search" ? "Back" : "Library"}
            </button>
            <span className="hint">
              {newMode === "search" ? "Search music" : newMode === "fundamentals" ? "Fundamentals" : "New music"}
            </span>
          </div>
        )}

        {newMode === "fundamentals" ? (
          <Suspense fallback={<p className="hint">Loading…</p>}>
            <FundamentalsBuilder onSave={(sh) => void onSaveSheet(sh)} saving={savingSheet} error={sheetError} />
          </Suspense>
        ) : newMode === "search" ? (
          <Suspense fallback={<p className="hint">Loading…</p>}>
            <LibrarySearch onPractice={onPractice} onDetailChange={setSearchDetail} />
          </Suspense>
        ) : (
          <NewMusicChoice
            busy={importing}
            error={importError}
            added={importAdded}
            onSearch={() => setNewMode("search")}
            onImport={() => importInputRef.current?.click()}
            onScan={() => setScanning(true)}
          />
        )}

        <input
          ref={importInputRef}
          type="file"
          // No `accept` filter: iOS hands MusicXML an inconsistent UTI and a filter greys
          // the file out in the Files picker (same reason as LibrarySearch's importer).
          style={{ display: "none" }}
          onChange={(e) => void onImportPick(e.target.files?.[0])}
        />

        {/* "Scan a page" fork: photograph a paper score, then drop straight into the reader
            like a picked PDF — leave the add flow so the grid's reader overlay can show. */}
        {scanning && (
          <Suspense fallback={null}>
            <ScanCapture
              onCancel={() => setScanning(false)}
              onSaved={(saved) => {
                setScanning(false);
                setNewMode(null);
                refresh();
                openReader(saved);
              }}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // --- A MusicXML document opened into the detail hub -------------------------------
  if (detail) {
    return (
      <Suspense fallback={<p className="hint">Loading…</p>}>
        <LibraryDetail
          score={detail}
          onBack={() => {
            closeDetail();
            refresh();
          }}
          onPractice={onPractice}
          // Your own library: a tap on a piece opens the SHEET, full screen, with no page
          // in front of it. See `straightToReader`.
          straightToReader
        />
      </Suspense>
    );
  }

  const folderItemCount = current ? counts.get(current.id) ?? 0 : 0;
  const empty = items.length === 0;

  return (
    <div className={["panel library-home", selecting ? "is-selecting" : ""].filter(Boolean).join(" ")}>
      <div className="row library-home-head">
        <div>
          {current ? (
            <>
              <button
                ref={setRootTarget}
                className={["text-btn library-crumb", drag.overId === ROOT_TARGET ? "drop-over" : ""].join(" ")}
                onClick={() => setFolderId(upId)}
                aria-label={tf("Back to {where}", { where: upId ? folders.find((f) => f.id === upId)?.name ?? tf("Library", {}) : tf("Library", {}) })}
              >
                ←
              </button>
              <strong className="library-home-title">{current.name}</strong>
            </>
          ) : (
            <strong className="library-home-title">Library</strong>
          )}
          <div className="hint">
            {current
              ? `${folderItemCount} item${folderItemCount === 1 ? "" : "s"}`
              : docs.length === 0 && !loading
                ? "No saved music yet"
                : `${docs.length} item${docs.length === 1 ? "" : "s"}${folders.length ? ` · ${folders.length} folder${folders.length === 1 ? "" : "s"}` : ""}`}
          </div>
          {/* The server is refusing this account's library writes until consent lands
              (see syncHold.ts). Everything on the device keeps working; say why it
              isn't backing up rather than let the sync fail quietly forever. */}
          {hold && (
            <div className="hint library-hold" role="status">
              {libraryHoldCopy(hold)}
              {/* The age hold is the one the player can answer on the spot: the birth-year
                  prompt is the only way an account answers the gate (Settings has no such
                  control), and the library's own writes never raise it — so the line
                  carries the button that does. */}
              {hold === "age_unknown" && (
                <button className="text-btn" onClick={() => void answerAgeHold()}>
                  Enter your birth year
                </button>
              )}
            </div>
          )}
        </div>
        {/* "Select" sits to the LEFT of the layout toggle, and in select mode becomes the
            select-all / Done pair — the toggle keeps its place either way. */}
        <div className="library-home-actions">
          {selecting ? (
            <>
              <button
                className="tonal"
                onClick={() => setSelected(everythingTicked ? [] : itemIds)}
                disabled={empty}
              >
                {everythingTicked ? "Deselect all" : "Select all"}
              </button>
              <ViewToggle view={view} onChange={setView} />
              <button className="primary" onClick={endSelect}>
                Done
              </button>
            </>
          ) : (
            <>
              <button className="tonal" onClick={beginSelect} disabled={empty}>
                Select
              </button>
              <ViewToggle view={view} onChange={setView} />
            </>
          )}
        </div>
      </div>

      {docs.length > 6 && (
        <input
          className="library-home-filter"
          type="search"
          value={query}
          placeholder="Filter your library…"
          onChange={(e) => setQuery(e.target.value)}
        />
      )}

      {/* Inside Fundamentals, the way to get MORE of what this folder holds is the exercise
          search — and it is the only folder in the library whose contents the app writes.
          Reaching it from the floating + (three taps, and only from the root) was the long
          way round, so the shelf itself offers it. */}
      {current?.id === FUNDAMENTALS_FOLDER_ID && !selecting && (
        <button
          className="tonal"
          style={{ marginTop: 12 }}
          onClick={() => setNewMode("fundamentals")}
        >
          <TargetIcon />
          Find an exercise
        </button>
      )}

      {empty ? (
        <LibraryEmpty
          inFolder={!!current}
          fundamentals={current?.id === FUNDAMENTALS_FOLDER_ID}
          filtered={!!q}
        />
      ) : (
        // One grid for both kinds, in the user's own order — a folder can sit between two
        // scores. Every tile is draggable (press and hold), and the caret classes show
        // where a dragged tile would land. In list view the same tiles re-shape into
        // full-width rows (`is-row`), so nothing about the order or the gestures changes.
        <div className={["library-grid", view === "list" ? "is-list" : ""].filter(Boolean).join(" ")}>
          {items.map((item, i) => {
            const chrome: TileChrome = {
              itemId: item.id,
              view,
              setTile: drag.setTile,
              dragging: drag.item?.id === item.id,
              insert:
                drag.insertAt === i
                  ? "before"
                  : drag.insertAt === items.length && i === items.length - 1
                    ? "after"
                    : null,
              selecting,
              selected: selected.includes(item.id),
              onToggle: () => toggleItem(item.id),
            };
            return item.kind === "folder" ? (
              <FolderTile
                key={item.id}
                chrome={chrome}
                folder={item.folder}
                count={counts.get(item.folder.id) ?? 0}
                menuOpen={menu === item.id}
                dropOver={drag.overId === item.id}
                setTarget={drag.setTarget}
                onLift={drag.startPress}
                onOpen={() => setFolderId(item.folder.id)}
                onMenu={() => setMenu(menu === item.id ? null : item.id)}
                closeMenu={() => setMenu(null)}
              />
            ) : (
              <DocTile
                key={item.id}
                chrome={chrome}
                doc={item.doc}
                busy={fetching === item.id}
                menuOpen={menu === item.id}
                onLift={drag.startPress}
                onOpen={() => openDoc(item.doc)}
                onMenu={() => setMenu(menu === item.id ? null : item.id)}
                onRename={() => {
                  setMenu(null);
                  onRenameDoc(item.doc);
                }}
                onMove={() => {
                  setMenu(null);
                  setMoving(item.doc);
                }}
                onRemove={() => {
                  setMenu(null);
                  void removeDoc(item.doc, refresh);
                }}
              />
            );
          })}
        </div>
      )}

      {/* Click-away layer so an open card menu closes on the next tap anywhere. */}
      {menu && <div className="library-menu-scrim" onClick={() => setMenu(null)} />}

      {/* Both ways to add — a folder to organise with, or music to put in it — live under
          one floating + in the thumb's corner rather than two buttons crowding the header
          row (which had to wrap on a phone). Tapping it fans the two out above itself; the
          + turns into an × so the open state is obvious. Hidden in select mode, where the
          bottom belongs to the bulk-action bar. */}
      {!selecting && (
        <>
          {addOpen && <div className="library-menu-scrim" onClick={() => setAddOpen(false)} />}
          <div className="library-fab-wrap">
            {addOpen && (
              <div className="library-fab-menu" role="menu">
                <button
                  role="menuitem"
                  className="library-fab-item"
                  onClick={() => {
                    setAddOpen(false);
                    onNewFolder();
                  }}
                >
                  <span className="library-fab-item-icon">
                    <FolderPlusGlyph />
                  </span>
                  New folder
                </button>
                <button
                  role="menuitem"
                  className="library-fab-item"
                  onClick={() => {
                    setAddOpen(false);
                    setNewMode("choose");
                  }}
                >
                  <span className="library-fab-item-icon">
                    <NoteAddGlyph />
                  </span>
                  New music
                </button>
                {/* Fundamentals is a third SUPPLY ROUTE, beside searching and importing:
                    music the app writes for you. It belongs on this menu for the same
                    reason the other two do — it is a way music gets into the library. */}
                <button
                  role="menuitem"
                  className="library-fab-item"
                  onClick={() => {
                    setAddOpen(false);
                    setNewMode("fundamentals");
                  }}
                >
                  <span className="library-fab-item-icon">
                    <TargetIcon />
                  </span>
                  Fundamentals
                </button>
              </div>
            )}
            <button
              className={["library-fab", addOpen ? "open" : ""].filter(Boolean).join(" ")}
              onClick={() => setAddOpen((o) => !o)}
              aria-label={addOpen ? "Close add menu" : "Add to your library"}
              aria-haspopup="menu"
              aria-expanded={addOpen}
            >
              <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </>
      )}

      {selecting && (
        <SelectBar
          count={plan.count}
          note={bulkNote}
          busy={bulkBusy}
          canExport={plan.exportable.length > 0}
          canDuplicate={canDuplicateAny}
          onExport={() => void runBulk("export", () => exportSelection(plan))}
          onDuplicate={() => void runBulk("duplicate", () => duplicateSelection(plan, docs))}
          onDelete={onBulkDelete}
        />
      )}

      {moving && (
        <MoveSheet
          doc={moving}
          folders={folders}
          currentFolderId={membership[moving.key] ?? null}
          onClose={() => setMoving(null)}
        />
      )}

      {reading && (
        <Suspense fallback={null}>
          <PdfReader importId={reading.id} title={reading.title} onClose={() => closeReader()} />
        </Suspense>
      )}

      {/* The lifted tile, floating under the finger while it's dragged into a folder or to
          a new spot. Positioned imperatively by the hook, so this doesn't re-render as it
          moves. */}
      {drag.item && (
        <div className="lib-drag-ghost" ref={drag.setGhostRef} aria-hidden="true">
          {drag.item.face === "folder" ? (
            <span
              className={["lib-face", "lib-folder", "lib-drag-cover", drag.item.sheets ? "" : "is-empty"].join(" ")}
              data-color={drag.item.color}
            >
              <FolderArt sheets={drag.item.sheets ?? 0} />
            </span>
          ) : (
            <span className="lib-face lib-doc lib-drag-cover" data-kind={drag.item.face}>
              <span className="lib-doc-cover">
                {drag.item.face === "pdf" ? <PageGlyph /> : <NoteGlyph />}
              </span>
            </span>
          )}
          <span className="lib-drag-name">{drag.item.title}</span>
        </div>
      )}
    </div>
  );
}

/** Everything a tile needs to take part in the shared, hand-sortable grid. */
interface TileChrome {
  /** Grid-order identity — a doc key, or `folder:<id>`. */
  itemId: string;
  /** Draw as a cover on the board, or as a full-width row in the list. */
  view: LibraryView;
  setTile: (id: string, node: HTMLElement | null) => void;
  /** This tile is the one being carried (its ghost is under the finger). */
  dragging: boolean;
  /** Draw the "it lands here" caret on this side, if the drop point is next to us. */
  insert: "before" | "after" | null;
  /** Select mode is on: this tile is a checkbox, not a shortcut into the document. */
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
}

/** The tile's outer box: grid classes, the drop caret, and the rect the reorder gesture
 *  measures against. Shared by folders and documents so both sort the same way — and by
 *  both views, since a row is the same tile under `is-row` (see the list-view CSS).
 *
 *  `onNode` gets the same element as the reorder gesture does, so a folder in list view
 *  can claim the whole row as its drop target.
 *
 *  In select mode the shell also carries the tick circle and, over the whole tile, the
 *  surface that ticks it. One transparent layer rather than rewiring every handler
 *  underneath: a tap anywhere on a tile — cover, name, subtitle — selects it, which is what
 *  makes the mode feel like the Files app rather than a grid with checkboxes bolted on. */
function TileShell({
  chrome,
  label,
  extra,
  onNode,
  children,
}: {
  chrome: TileChrome;
  /** The tile's name — what the checkbox announces. */
  label: string;
  extra?: string;
  onNode?: (node: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const { setTile, itemId } = chrome;
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      setTile(itemId, node);
      onNode?.(node);
    },
    [setTile, itemId, onNode],
  );
  return (
    <div
      ref={ref}
      className={[
        "lib-tile",
        chrome.view === "list" ? "is-row" : "",
        chrome.dragging ? "dragging" : "",
        chrome.insert ? `insert-${chrome.insert}` : "",
        chrome.selecting ? "selecting" : "",
        chrome.selecting && chrome.selected ? "picked" : "",
        extra ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {chrome.selecting && (
        <>
          <span className={["lib-check", chrome.selected ? "on" : ""].filter(Boolean).join(" ")} aria-hidden="true">
            {chrome.selected && <TickGlyph />}
          </span>
          <button
            type="button"
            className="lib-select-hit"
            role="checkbox"
            aria-checked={chrome.selected}
            aria-label={label}
            onClick={chrome.onToggle}
          />
        </>
      )}
      {children}
    </div>
  );
}

/** The tile's name. On the board it's a caption under the cover, which is already the tap
 *  target; in a row the cover shrinks to a 46px chip, so the name earns its own tap —
 *  it opens and lifts exactly like the face, which is what makes a row feel like a row.
 *
 *  `translate="no"` because this is STORED content, not UI copy: the DOM translator matches
 *  whole rendered strings against the dictionary, so a name that happens to be a key — the
 *  built-in "Fundamentals" folder every account is seeded with, or a piece called "Scales",
 *  "Home", "Violin" — was rewritten on screen while the filter box below still matched the
 *  stored English. The one folder everybody has became unfindable by the only name it shows,
 *  and Rename then offered a word the player had never seen. i18n.ts's `skip()` honours this. */
function TileName({
  list,
  label,
  selecting,
  onOpen,
  onLift,
}: {
  list: boolean;
  label: string;
  selecting: boolean;
  onOpen: () => void;
  onLift: (e: ReactPointerEvent) => void;
}) {
  if (!list)
    return (
      <span className="lib-name" translate="no" title={label}>
        {label}
      </span>
    );
  return (
    <button
      className="lib-name lib-name-btn"
      translate="no"
      title={label}
      onClick={onOpen}
      onPointerDown={onLift}
      tabIndex={selecting ? -1 : undefined}
    >
      {label}
    </button>
  );
}

/** The folder silhouette: a shaded back panel with a raised tab, sheets of music paper
 *  peeking out, and a lit front pocket over them — all decorative, see `.lib-folder`.
 *  `sheets` is how much is inside, so the paper matches it: one piece shows one sheet,
 *  two show two, and three or more show three (past that the pile stops growing — the
 *  count badge carries the exact number). An empty folder drops the paper altogether and
 *  its front closes flat over the back (`.is-empty`), so it reads as a shut, empty folder. */
function FolderArt({ sheets }: { sheets: number }) {
  const shown = Math.max(0, Math.min(3, Math.trunc(sheets)));
  return (
    <>
      <span className="lib-folder-back" aria-hidden="true" />
      {shown > 0 && <span className="lib-folder-papers" data-sheets={shown} aria-hidden="true" />}
      <span className="lib-folder-front" aria-hidden="true" />
    </>
  );
}

function FolderTile({
  chrome,
  folder,
  count,
  menuOpen,
  dropOver,
  setTarget,
  onLift,
  onOpen,
  onMenu,
  closeMenu,
}: {
  chrome: TileChrome;
  folder: LibraryFolder;
  count: number;
  menuOpen: boolean;
  dropOver: boolean;
  setTarget: (id: string, node: HTMLElement | null) => void;
  onLift: (e: ReactPointerEvent, item: DragItem) => void;
  onOpen: () => void;
  onMenu: () => void;
  closeMenu: () => void;
}) {
  const tf = useTf();
  const rename = useLibraryFolders((s) => s.rename);
  const recolor = useLibraryFolders((s) => s.recolor);
  const toggleFav = useLibraryFolders((s) => s.toggleFavorite);
  const remove = useLibraryFolders((s) => s.remove);

  const itemId = chrome.itemId;
  const list = chrome.view === "list";
  const lift = (e: ReactPointerEvent) =>
    onLift(e, { id: itemId, title: folder.name, face: "folder", color: folder.color, sheets: count });

  // Where a dragged tile has to be released to be filed in here. On the board that's the
  // cover's centre (its outer band belongs to reordering — see DRAG.FOLDER_CORE). In a row
  // the cover is only 46px, which would be a mean target on a moving finger, so the whole
  // row takes the job: same centred-core rule, applied to a box you can actually hit.
  const faceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (list) return; // the row registers itself below
    setTarget(itemId, faceRef.current);
    return () => setTarget(itemId, null);
  }, [itemId, setTarget, list]);
  const onNode = useCallback(
    (node: HTMLElement | null) => {
      if (list) setTarget(itemId, node);
    },
    [list, itemId, setTarget],
  );

  return (
    <TileShell
      chrome={chrome}
      label={`${folder.name}, ${folder.locked ? "locked folder" : "folder"}`}
      extra={dropOver ? "drop-over" : ""}
      onNode={onNode}
    >
      <span className="lib-slot">
        <button
          ref={faceRef}
          className={["lib-face", "lib-folder", count === 0 ? "is-empty" : ""].join(" ")}
          data-color={folder.color}
          onClick={onOpen}
          // A folder is draggable too — between two tiles it reorders (it shares one
          // sequence with the documents), and onto another folder's centre it nests.
          onPointerDown={lift}
          // Selecting: the tick layer above owns every tap, so keep the tab stop out of
          // reach too — the checkbox is the control now.
          tabIndex={chrome.selecting ? -1 : undefined}
          aria-label={tf("Open folder {name}", { name: folder.name })}
        >
          <FolderArt sheets={count} />
          {/* A locked folder (Fundamentals) is the app's shelf, not the player's — it can't
              be deleted, and the cover says so with a padlock on the pocket. Decorative:
              the label below carries "locked" for anyone who isn't looking at it. */}
          {folder.locked && <span className="lib-lock" aria-hidden="true" />}
          {folder.favorite && (
            <span className="lib-star" aria-hidden="true">
              <StarIcon size={14} filled />
            </span>
          )}
        </button>
      </span>
      <div className="lib-cap">
        <TileName
          list={list}
          label={folder.name}
          selecting={chrome.selecting}
          onOpen={onOpen}
          onLift={lift}
        />
        {!chrome.selecting && (
          <button className="lib-menu-btn" aria-label={tf("{name} options", { name: folder.name })} onClick={onMenu}>
            ⋯
          </button>
        )}
      </div>
      {/* One phrase: a plural "s" spliced on as its own text node is untranslatable. */}
      <span className="lib-sub">{count === 1 ? "1 item" : tf("{n} items", { n: count })}</span>

      {menuOpen && (
        <div className="lib-menu" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              closeMenu();
              const name = window.prompt(copy().renameFolder, folder.name);
              if (name != null) rename(folder.id, name);
            }}
          >
            Rename
          </button>
          <button
            role="menuitem"
            onClick={() => {
              closeMenu();
              toggleFav(folder.id);
            }}
          >
            {folder.favorite ? "Unfavorite" : "Favorite"}
          </button>
          <div className="lib-swatches" role="group" aria-label="Folder color">
            {FOLDER_COLORS.map((c) => (
              <button
                key={c}
                className={["lib-swatch", folder.color === c ? "on" : ""].join(" ")}
                data-color={c}
                aria-label={c}
                onClick={() => {
                  closeMenu();
                  recolor(folder.id, c as FolderColor);
                }}
              />
            ))}
          </div>
          {/* A locked folder (Fundamentals) is the app's, not the player's — it is where
              every generated sheet is filed, so it has to be there. The store refuses the
              delete too; this is so the menu never offers what would silently do nothing.
              Everything INSIDE it is ordinary and deletable. */}
          {!folder.locked && (
            <button
              role="menuitem"
              className="lib-menu-danger"
              onClick={() => {
                closeMenu();
                if (window.confirm(copy().deleteFolder(folder.name))) remove(folder.id);
              }}
            >
              Delete folder
            </button>
          )}
        </div>
      )}
    </TileShell>
  );
}

function DocTile({
  chrome,
  doc,
  busy,
  menuOpen,
  onLift,
  onOpen,
  onMenu,
  onRename,
  onMove,
  onRemove,
}: {
  chrome: TileChrome;
  doc: LibraryDoc;
  /** Its pages are being pulled down from the account right now. */
  busy: boolean;
  menuOpen: boolean;
  onLift: (e: ReactPointerEvent, item: DragItem) => void;
  onOpen: () => void;
  onMenu: () => void;
  onRename: () => void;
  onMove: () => void;
  onRemove: () => void;
}) {
  const tf = useTf();
  const list = chrome.view === "list";
  const cover = coverSourceFor(doc);
  const lift = (e: ReactPointerEvent) => onLift(e, { id: doc.key, title: doc.title, face: doc.kind });
  // A row's cover is too small to carry the "Scan"/"Score" and "Offline" corner tags the
  // board paints on it (the CSS hides them), so the subtitle says it in words instead.
  const sub = list
    ? [
        doc.kind === "pdf" ? "Scan" : "Score",
        doc.composer,
        doc.elsewhere ? "On another device" : doc.offline ? "Offline" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : doc.composer;

  return (
    <TileShell chrome={chrome} label={`${doc.title}, ${doc.kind === "pdf" ? "scan" : "score"}`}>
      <span className="lib-slot">
        <button
          className="lib-face lib-doc"
          data-kind={doc.kind}
          onClick={onOpen}
          onPointerDown={lift}
          tabIndex={chrome.selecting ? -1 : undefined}
        >
          <span className="lib-doc-cover" aria-hidden="true">
            {doc.kind === "pdf" ? <PageGlyph /> : <NoteGlyph />}
          </span>
          {/* The piece's actual first page, over the glyph, once it has been rendered — a scan
              decoded out of its PDF, a score engraved by OSMD. Board only: a row's cover is a
              46px chip, at which a page is a grey smudge and the glyph says more (the same
              reason the row hides the staff lines and the corner tags). `coverSourceFor`
              returns null for anything with no page to show, so those tiles keep the face they
              always had. */}
          {!list && cover && <PageCover id={cover.id} url={cover.url} />}
          <span className="lib-kindtag">{doc.kind === "pdf" ? "Scan" : "Score"}</span>
          {doc.elsewhere ? (
            // Three states, and the difference matters to the player: its pages are on
            // their way, they are on the account and one tap away, or they never left the
            // device that imported them and this tap cannot help.
            <span
              className="lib-badge"
              title={
                busy
                  ? "Downloading its pages"
                  : doc.scan && accountHasScan(doc.scan.id)
                    ? "On another device — tap to download"
                    : "On another device, not sent to your account yet"
              }
            >
              {busy ? "Getting…" : doc.scan && accountHasScan(doc.scan.id) ? "Tap to get" : "Elsewhere"}
            </span>
          ) : (
            doc.offline && <span className="lib-badge" title="Saved offline">Offline</span>
          )}
        </button>
      </span>
      <div className="lib-cap">
        <TileName
          list={list}
          label={doc.title}
          selecting={chrome.selecting}
          onOpen={onOpen}
          onLift={lift}
        />
        {!chrome.selecting && (
          <button className="lib-menu-btn" aria-label={tf("{name} options", { name: doc.title })} onClick={onMenu}>
            ⋯
          </button>
        )}
      </div>
      {sub && <span className="lib-sub">{sub}</span>}

      {menuOpen && (
        <div className="lib-menu" role="menu">
          <button role="menuitem" onClick={onOpen}>
            Open
          </button>
          <button role="menuitem" onClick={onRename}>
            Rename
          </button>
          <button role="menuitem" onClick={onMove}>
            Move to folder…
          </button>
          <button role="menuitem" className="lib-menu-danger" onClick={onRemove}>
            {doc.origin === "scan" || doc.origin === "import" ? "Delete" : "Remove"}
          </button>
        </div>
      )}
    </TileShell>
  );
}

/**
 * Board ⇄ list, sitting to the left of "New folder". Two icon buttons in one segmented
 * pill: covers on a board, or one row per item. Icons rather than words because this shares
 * a header row with two text buttons on a phone-width screen — each carries its name in
 * `aria-label`/`title`, and the pressed state is announced.
 */
function ViewToggle({ view, onChange }: { view: LibraryView; onChange: (v: LibraryView) => void }) {
  return (
    <div className="library-view-toggle" role="group" aria-label="Library layout">
      <button
        type="button"
        className={["library-view-btn", view === "board" ? "on" : ""].filter(Boolean).join(" ")}
        aria-pressed={view === "board"}
        aria-label="Board view"
        title="Board view"
        onClick={() => onChange("board")}
      >
        <BoardGlyph />
      </button>
      <button
        type="button"
        className={["library-view-btn", view === "list" ? "on" : ""].filter(Boolean).join(" ")}
        aria-pressed={view === "list"}
        aria-label="List view"
        title="List view"
        onClick={() => onChange("list")}
      >
        <ListGlyph />
      </button>
    </div>
  );
}

/**
 * The select-mode bar: what's ticked on the left, what you can do with it on the right.
 * Fixed above the tab bar, like the Files app's action toolbar.
 *
 * An action is offered only when the selection can actually take it — Duplicate greys out
 * for a pile of catalogue pieces (nothing there is this device's to copy), Export greys out
 * when nothing has a file behind it. After a run, the count is replaced by what happened
 * ("3 duplicated · 1 skipped") until the next tick, so a partly-skipped batch says so
 * instead of looking like a clean success.
 */
function SelectBar({
  count,
  note,
  busy,
  canExport,
  canDuplicate,
  onExport,
  onDuplicate,
  onDelete,
}: {
  count: number;
  note: string | null;
  busy: null | "export" | "duplicate" | "delete";
  canExport: boolean;
  canDuplicate: boolean;
  onExport: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const idle = busy === null;
  return (
    <div className="library-select-bar" role="toolbar" aria-label="Selected items">
      <span className="library-select-count" role="status">
        {note ?? (count ? `${count} selected` : "Select items")}
      </span>
      <div className="library-select-acts">
        <button className="text-btn" disabled={!idle || !canExport} onClick={onExport}>
          {busy === "export" ? "Exporting…" : "Export"}
        </button>
        <button className="text-btn" disabled={!idle || !canDuplicate} onClick={onDuplicate}>
          {busy === "duplicate" ? "Duplicating…" : "Duplicate"}
        </button>
        <button
          className="text-btn library-select-danger"
          disabled={!idle || count === 0}
          onClick={onDelete}
        >
          {busy === "delete" ? "Deleting…" : "Delete"}
        </button>
      </div>
    </div>
  );
}

/** Bottom sheet to file a document into a folder (or move it back to the root). */
function MoveSheet({
  doc,
  folders,
  currentFolderId,
  onClose,
}: {
  doc: LibraryDoc;
  folders: LibraryFolder[];
  currentFolderId: string | null;
  onClose: () => void;
}) {
  const assign = useLibraryFolders((s) => s.assign);
  const create = useLibraryFolders((s) => s.create);
  const pick = (folderId: string | null) => {
    assign(doc.key, folderId);
    onClose();
  };
  return (
    <div className="lib-sheet-scrim" onClick={onClose}>
      <div className="lib-sheet" role="dialog" aria-label="Move to folder" onClick={(e) => e.stopPropagation()}>
        <div className="lib-sheet-head">
          <strong>Move “{doc.title}”</strong>
          <button className="text-btn" onClick={onClose}>
            Done
          </button>
        </div>
        <button
          className={["lib-sheet-row", currentFolderId === null ? "on" : ""].join(" ")}
          onClick={() => pick(null)}
        >
          <span className="lib-sheet-dot" data-color="none" />
          Library (no folder)
        </button>
        {folders.map((f) => (
          <button
            key={f.id}
            className={["lib-sheet-row", currentFolderId === f.id ? "on" : ""].join(" ")}
            onClick={() => pick(f.id)}
          >
            <span className="lib-sheet-dot" data-color={f.color} />
            <span translate="no">{f.name}</span>
          </button>
        ))}
        <button
          className="lib-sheet-row lib-sheet-new"
          onClick={() => {
            const name = window.prompt(copy().nameFolder);
            if (name && name.trim()) pick(create(name).id);
          }}
        >
          ＋ New folder…
        </button>
      </div>
    </div>
  );
}

/**
 * The "+ New Music" picker: how do you want to add music? Three paths, matching the real
 * supply routes — search the public-domain catalogue, import a file you already have (a
 * teacher's MusicXML, a PDF part), or scan a paper page with the camera. Import routes by
 * content (see onImportPick): a PDF opens in the reader, a MusicXML becomes a gradeable
 * piece in the grid; a scan is pinned locally and opens straight in the reader.
 */
function NewMusicChoice({
  busy,
  error,
  added,
  onSearch,
  onImport,
  onScan,
}: {
  busy: boolean;
  error: string | null;
  added: string | null;
  onSearch: () => void;
  onImport: () => void;
  onScan: () => void;
}) {
  return (
    <div className="library-choice">
      <button className="library-choice-card" onClick={onSearch} disabled={busy}>
        <span className="library-choice-icon">
          <SearchGlyph />
        </span>
        <span className="library-choice-text">
          <strong>Search for music</strong>
          <span className="hint">Browse the public-domain catalogue and add a score.</span>
        </span>
      </button>

      <button className="library-choice-card" onClick={onImport} disabled={busy}>
        <span className="library-choice-icon">
          <ImportGlyph />
        </span>
        <span className="library-choice-text">
          <strong>{busy ? "Importing…" : "Import a file"}</strong>
          <span className="hint">Bring in a MusicXML or PDF from your device.</span>
        </span>
      </button>

      <button className="library-choice-card" onClick={onScan} disabled={busy}>
        <span className="library-choice-icon">
          <ScanGlyph />
        </span>
        <span className="library-choice-text">
          <strong>Scan a page</strong>
          <span className="hint">Photograph a paper score to read it in-app.</span>
        </span>
      </button>

      {error && <p className="form-error">{error}</p>}
      {added && (
        <p className="hint" role="status" style={{ marginTop: 4 }}>
          “{added}” was added to your library ✓
        </p>
      )}
    </div>
  );
}

/**
 * Which of the three empty libraries you're looking at: a filter that matched
 * nothing, an empty folder, or a library with nothing in it yet. Renamed off
 * `EmptyState` so the shared block from ui/ can keep that name — this is the
 * chooser, that's the presentation.
 */
function LibraryEmpty({
  inFolder,
  fundamentals = false,
  filtered,
}: {
  inFolder: boolean;
  /** The app's own Fundamentals shelf, which is filled by generating, not by dragging. */
  fundamentals?: boolean;
  filtered: boolean;
}) {
  if (filtered)
    return (
      <EmptyState className="library-empty" icon={<SearchIcon />}>
        Nothing matches that filter.
      </EmptyState>
    );
  if (fundamentals)
    return (
      <EmptyState className="library-empty" icon={<TargetIcon />}>
        No exercises here yet. Tap <strong>Find an exercise</strong> above to look one up — a scale,
        an arpeggio, double stops — and save it here as sheet music.
      </EmptyState>
    );
  if (inFolder)
    return (
      <EmptyState className="library-empty" icon={<BookIcon />}>
        This folder is empty. Back in the library, press and hold a document and drag it onto this folder — or open
        its ⋯ menu and choose <strong>Move to folder…</strong>.
      </EmptyState>
    );
  return (
    <EmptyState className="library-empty" icon={<BookIcon />}>
      Your library is empty. Tap the <strong>+</strong> in the corner and choose <strong>New music</strong> to search
      the public-domain catalogue or import a MusicXML/PDF file — anything you save shows up here. The same button's{" "}
      <strong>New folder</strong> is how you organise it.
    </EmptyState>
  );
}

// --- glyphs ------------------------------------------------------------------------
// (Folders draw their own folder silhouette in CSS — see `.lib-folder`.)

/** The two rows of the floating + menu, at menu-row size (the tile glyphs are 34px). */
function FolderPlusGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
        fill="currentColor"
        opacity="0.9"
      />
      {/* punched out of the folder in the icon slot's own colour */}
      <path d="M12 10.5v6M9 13.5h6" stroke="var(--md-secondary-container)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
function NoteAddGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M8 16.5a2 2 0 1 1-2-2c.45 0 .86.15 1.2.4V5l9-1.8v8.3a2 2 0 1 1-2-2c.45 0 .86.15 1.2.4V5.6L8 7.1z"
        fill="currentColor"
      />
      <path d="M18.5 15v5M16 17.5h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function NoteGlyph() {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9 17.5a2.5 2.5 0 1 1-2.5-2.5c.6 0 1.1.2 1.5.5V5l10-2v9.5A2.5 2.5 0 1 1 15.5 10c.6 0 1.1.2 1.5.5V6L9 7.6z"
        fill="currentColor"
      />
    </svg>
  );
}
function PageGlyph() {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 3h8l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="currentColor" opacity="0.9" />
      <path d="M14 3v4h4" fill="none" stroke="var(--md-surface-container-low)" strokeWidth="1.4" />
    </svg>
  );
}
// The tick inside a selected tile's circle. The ring itself is CSS (`.lib-check`), so
// this is only the mark that appears once it fills in.
function TickGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 12.5l4.5 4.5L19 7.5"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
// The two layouts, drawn as what they are: a 2×2 board of covers, and stacked rows each
// with a leading chip (the small cover) and a line of text.
function BoardGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="3" y="3" width="8" height="8" rx="1.6" />
      <rect x="13" y="3" width="8" height="8" rx="1.6" />
      <rect x="3" y="13" width="8" height="8" rx="1.6" />
      <rect x="13" y="13" width="8" height="8" rx="1.6" />
    </svg>
  );
}
function ListGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="3" y="4" width="5" height="5" rx="1.4" />
      <rect x="3" y="14" width="5" height="5" rx="1.4" />
      <rect x="10" y="5" width="11" height="2.2" rx="1.1" />
      <rect x="10" y="15" width="11" height="2.2" rx="1.1" />
    </svg>
  );
}
function SearchGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2" />
      <path d="M16 16l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
function ImportGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3v11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M8 10l4 4 4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 20h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
// A scan-frame silhouette (bracketed corners + a scan line) — reads as "capture a page".
function ScanGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 8V6a2 2 0 0 1 2-2h2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M16 4h2a2 2 0 0 1 2 2v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M20 16v2a2 2 0 0 1-2 2h-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M8 20H6a2 2 0 0 1-2-2v-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M4 12h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
