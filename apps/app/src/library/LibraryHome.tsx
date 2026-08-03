import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { LibraryScore } from "../api/client.ts";
import { community } from "../api/community.ts";
import { deleteImport } from "../api/imports.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { useLibraryDocs, type LibraryDoc } from "./useLibraryDocs.ts";
import { captureFile } from "./importCapture.ts";
import { ROOT_TARGET } from "./dragToFolder.ts";
import { liveParentId } from "./folderNest.ts";
import { useFolderDrag, type DragItem } from "./useFolderDrag.ts";
import {
  applyOrder,
  folderIdOf,
  folderItemId,
  moveWithin,
  nudgeWithin,
  orderScope,
} from "./libraryOrder.ts";
import {
  FOLDER_COLORS,
  useLibraryFolders,
  type FolderColor,
  type LibraryFolder,
} from "../state/useLibraryFolders.ts";
import { useLibraryView, type LibraryView } from "../state/useLibraryView.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useImports } from "../state/useImports.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useReaderSession } from "../state/useReaderSession.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { BookIcon, SearchIcon } from "../ui/icons.tsx";
import { track } from "../analytics/track.ts";

// The search / import screen is now reached from "+ New" — lazy so the grid is the
// light default and the search bundle only loads when someone goes to add music.
const LibrarySearch = lazy(() =>
  import("./LibrarySearch.tsx").then((m) => ({ default: m.LibrarySearch })),
);
// Opening a MusicXML document reuses the existing detail hub (play / grade / download).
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
 * opens it (a scan in the PDF reader, a MusicXML score in LibraryDetail). "+ New Music"
 * is where music comes from — it first asks how you want to add (search the catalogue,
 * import a file, or scan a paper page), then opens the matching screen. Folders are a local organisation layer
 * (see useLibraryFolders); a document can be filed into one without moving the underlying file.
 *
 * Folders and documents share ONE hand-sortable sequence rather than sitting in separate
 * bands, so a folder can live between two scores — press and hold any tile to drag it
 * where you want it (or use its ⋯ menu). Dropping onto the middle of a folder files the
 * dragged tile into it instead — a document is shelved there, a folder nests inside it
 * (see folderNest.ts); the order is persisted per view (see libraryOrder.ts).
 *
 * The same items draw two ways — the board of covers, or a compact one-per-row list (see
 * useLibraryView; the toggle sits beside "New folder"). It is one sequence and one set of
 * gestures either way: the list is the board's tiles re-shaped by CSS, so a drag files and
 * re-sorts exactly as it does on the board.
 */
export function LibraryHome({ onPractice }: LibraryHomeProps) {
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
  const [newMode, setNewMode] = useState<null | "choose" | "search">(null);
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
  // A MusicXML document opened into the detail hub.
  const [detail, setDetail] = useState<{ score: LibraryScore } | null>(null);
  // The open card menu ("folder:<id>" | "doc:<key>"), and the move-to-folder target.
  const [menu, setMenu] = useState<string | null>(null);
  const [moving, setMoving] = useState<LibraryDoc | null>(null);
  const [query, setQuery] = useState("");

  // Scanned-PDF reader lives in the module store so a tab bounce doesn't drop it.
  const reading = useReaderSession((s) => s.open);
  const openReader = useReaderSession((s) => s.openReader);
  const closeReader = useReaderSession((s) => s.closeReader);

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
  // The ⋯ menus' keyboard-reachable equivalent of a drag: shuffle a tile one place.
  const onNudge = (itemId: string, delta: -1 | 1) =>
    reorder(scope, nudgeWithin(orderedIds, itemIds, itemId, delta));

  const openDoc = (doc: LibraryDoc) => {
    setMenu(null);
    if (doc.kind === "pdf" && doc.scan) {
      openReader(doc.scan);
    } else if (doc.score) {
      track("piece_opened", { source: doc.score.source, from: "library" });
      setDetail({ score: doc.score });
    }
  };

  const onNewFolder = () => {
    const name = window.prompt("Name your folder");
    if (name && name.trim()) createFolder(name);
  };

  // "Import a file" on the "+ New Music" picker. One capture, routed by content (same as
  // LibrarySearch's importer): a PDF is pinned locally and opened straight in the reader; a
  // MusicXML/.mxl goes to the server and becomes a gradeable piece in the grid.
  const onImportPick = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    setImportError(null);
    setImportAdded(null);
    try {
      const { pdfMeta } = await import("./pdfjs.ts");
      const title = file.name.replace(/\.[^.]+$/, "");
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
            <span className="hint">{newMode === "search" ? "Search music" : "New music"}</span>
          </div>
        )}

        {newMode === "search" ? (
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
          score={detail.score}
          onBack={() => {
            setDetail(null);
            refresh();
          }}
          onPractice={onPractice}
        />
      </Suspense>
    );
  }

  const folderItemCount = current ? counts.get(current.id) ?? 0 : 0;
  const empty = items.length === 0;

  return (
    <div className="panel library-home">
      <div className="row library-home-head">
        <div>
          {current ? (
            <>
              <button
                ref={setRootTarget}
                className={["text-btn library-crumb", drag.overId === ROOT_TARGET ? "drop-over" : ""].join(" ")}
                onClick={() => setFolderId(upId)}
                aria-label={`Back to ${upId ? folders.find((f) => f.id === upId)?.name ?? "Library" : "Library"}`}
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
        </div>
        <div className="library-home-actions">
          <ViewToggle view={view} onChange={setView} />
          <button className="tonal" onClick={onNewFolder}>
            New folder
          </button>
          <button className="primary" onClick={() => setNewMode("choose")}>
            + New Music
          </button>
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

      {empty ? (
        <LibraryEmpty
          inFolder={!!current}
          filtered={!!q}
          onAdd={() => setNewMode("choose")}
          onNewFolder={onNewFolder}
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
              first: i === 0,
              last: i === items.length - 1,
              onNudge: (delta) => {
                setMenu(null);
                onNudge(item.id, delta);
              },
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
                menuOpen={menu === item.id}
                onLift={drag.startPress}
                onOpen={() => openDoc(item.doc)}
                onMenu={() => setMenu(menu === item.id ? null : item.id)}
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
            <span className="lib-face lib-folder lib-drag-cover" data-color={drag.item.color}>
              <FolderArt hasPapers />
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

/** Delete / un-save a document, origin-aware. Scans and imports are byte-destroying, so
 *  they confirm first; a starred or downloaded piece just drops the reference. */
async function removeDoc(doc: LibraryDoc, refresh: () => void): Promise<void> {
  const folders = useLibraryFolders.getState();
  if (doc.origin === "scan" && doc.scan) {
    if (!window.confirm(`Delete “${doc.title}”? This removes the scanned pages from this device.`)) return;
    await useImports.getState().remove(doc.scan.id);
  } else if (doc.origin === "import" && doc.score) {
    if (!window.confirm(`Delete “${doc.title}”? This removes your imported score.`)) return;
    await deleteImport(doc.score.ext_id);
    refresh();
  } else if (doc.origin === "repertoire" && doc.repertoireId != null) {
    const token = useCommunityAuth.getState().token;
    if (!token) return;
    await community.removeRepertoire(token, doc.repertoireId);
    refresh();
  } else if (doc.origin === "download" && doc.score) {
    await useDownloads.getState().remove(doc.score.uid);
  }
  folders.forget(doc.key);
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
  first: boolean;
  last: boolean;
  onNudge: (delta: -1 | 1) => void;
}

/** The tile's outer box: grid classes, the drop caret, and the rect the reorder gesture
 *  measures against. Shared by folders and documents so both sort the same way — and by
 *  both views, since a row is the same tile under `is-row` (see the list-view CSS).
 *
 *  `onNode` gets the same element as the reorder gesture does, so a folder in list view
 *  can claim the whole row as its drop target. */
function TileShell({
  chrome,
  extra,
  onNode,
  children,
}: {
  chrome: TileChrome;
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
        extra ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
}

/** The tile's name. On the board it's a caption under the cover, which is already the tap
 *  target; in a row the cover shrinks to a 46px chip, so the name earns its own tap —
 *  it opens and lifts exactly like the face, which is what makes a row feel like a row. */
function TileName({
  list,
  label,
  onOpen,
  onLift,
}: {
  list: boolean;
  label: string;
  onOpen: () => void;
  onLift: (e: ReactPointerEvent) => void;
}) {
  if (!list)
    return (
      <span className="lib-name" title={label}>
        {label}
      </span>
    );
  return (
    <button className="lib-name lib-name-btn" title={label} onClick={onOpen} onPointerDown={onLift}>
      {label}
    </button>
  );
}

/** Menu rows that shuffle a tile one place — the reachable equivalent of dragging it,
 *  for VoiceOver and for when a long-press drag is fiddly. */
function ReorderItems({ chrome }: { chrome: TileChrome }) {
  return (
    <>
      {!chrome.first && (
        <button role="menuitem" onClick={() => chrome.onNudge(-1)}>
          Move earlier
        </button>
      )}
      {!chrome.last && (
        <button role="menuitem" onClick={() => chrome.onNudge(1)}>
          Move later
        </button>
      )}
    </>
  );
}

/** The folder silhouette: a shaded back panel with a raised tab, sheets of music paper
 *  peeking out, and a lit front pocket over them — all decorative, see `.lib-folder`.
 *  An empty folder drops the paper and its front closes flat over the back
 *  (`.is-empty`), so it reads as a shut, empty folder. */
function FolderArt({ hasPapers }: { hasPapers: boolean }) {
  return (
    <>
      <span className="lib-folder-back" aria-hidden="true" />
      {hasPapers && <span className="lib-folder-papers" aria-hidden="true" />}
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
  const rename = useLibraryFolders((s) => s.rename);
  const recolor = useLibraryFolders((s) => s.recolor);
  const toggleFav = useLibraryFolders((s) => s.toggleFavorite);
  const remove = useLibraryFolders((s) => s.remove);

  const itemId = chrome.itemId;
  const list = chrome.view === "list";
  const lift = (e: ReactPointerEvent) =>
    onLift(e, { id: itemId, title: folder.name, face: "folder", color: folder.color });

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
    <TileShell chrome={chrome} extra={dropOver ? "drop-over" : ""} onNode={onNode}>
      <span className="lib-slot">
        <button
          ref={faceRef}
          className={["lib-face", "lib-folder", count === 0 ? "is-empty" : ""].join(" ")}
          data-color={folder.color}
          onClick={onOpen}
          // A folder is draggable too — between two tiles it reorders (it shares one
          // sequence with the documents), and onto another folder's centre it nests.
          onPointerDown={lift}
          aria-label={`Open folder ${folder.name}`}
        >
          <FolderArt hasPapers={count > 0} />
          {folder.favorite && <span className="lib-star" aria-hidden="true">★</span>}
        </button>
      </span>
      <div className="lib-cap">
        <TileName list={list} label={folder.name} onOpen={onOpen} onLift={lift} />
        <button className="lib-menu-btn" aria-label={`${folder.name} options`} onClick={onMenu}>
          ⋯
        </button>
      </div>
      <span className="lib-sub">{count} item{count === 1 ? "" : "s"}</span>

      {menuOpen && (
        <div className="lib-menu" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              closeMenu();
              const name = window.prompt("Rename folder", folder.name);
              if (name != null) rename(folder.id, name);
            }}
          >
            Rename
          </button>
          <ReorderItems chrome={chrome} />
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
          <button
            role="menuitem"
            className="lib-menu-danger"
            onClick={() => {
              closeMenu();
              if (window.confirm(`Delete the folder “${folder.name}”? Everything inside it moves up a level.`))
                remove(folder.id);
            }}
          >
            Delete folder
          </button>
        </div>
      )}
    </TileShell>
  );
}

function DocTile({
  chrome,
  doc,
  menuOpen,
  onLift,
  onOpen,
  onMenu,
  onMove,
  onRemove,
}: {
  chrome: TileChrome;
  doc: LibraryDoc;
  menuOpen: boolean;
  onLift: (e: ReactPointerEvent, item: DragItem) => void;
  onOpen: () => void;
  onMenu: () => void;
  onMove: () => void;
  onRemove: () => void;
}) {
  const list = chrome.view === "list";
  const lift = (e: ReactPointerEvent) => onLift(e, { id: doc.key, title: doc.title, face: doc.kind });
  // A row's cover is too small to carry the "Scan"/"Score" and "Offline" corner tags the
  // board paints on it (the CSS hides them), so the subtitle says it in words instead.
  const sub = list
    ? [doc.kind === "pdf" ? "Scan" : "Score", doc.composer, doc.offline ? "Offline" : null]
        .filter(Boolean)
        .join(" · ")
    : doc.composer;

  return (
    <TileShell chrome={chrome}>
      <span className="lib-slot">
        <button className="lib-face lib-doc" data-kind={doc.kind} onClick={onOpen} onPointerDown={lift}>
          <span className="lib-doc-cover" aria-hidden="true">
            {doc.kind === "pdf" ? <PageGlyph /> : <NoteGlyph />}
          </span>
          <span className="lib-kindtag">{doc.kind === "pdf" ? "Scan" : "Score"}</span>
          {doc.offline && <span className="lib-badge" title="Saved offline">Offline</span>}
        </button>
      </span>
      <div className="lib-cap">
        <TileName list={list} label={doc.title} onOpen={onOpen} onLift={lift} />
        <button className="lib-menu-btn" aria-label={`${doc.title} options`} onClick={onMenu}>
          ⋯
        </button>
      </div>
      {sub && <span className="lib-sub">{sub}</span>}

      {menuOpen && (
        <div className="lib-menu" role="menu">
          <button role="menuitem" onClick={onOpen}>
            Open
          </button>
          <button role="menuitem" onClick={onMove}>
            Move to folder…
          </button>
          <ReorderItems chrome={chrome} />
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
            {f.name}
          </button>
        ))}
        <button
          className="lib-sheet-row lib-sheet-new"
          onClick={() => {
            const name = window.prompt("Name your folder");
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
  filtered,
  onAdd,
  onNewFolder,
}: {
  inFolder: boolean;
  filtered: boolean;
  onAdd: () => void;
  onNewFolder: () => void;
}) {
  if (filtered)
    return (
      <EmptyState className="library-empty" icon={<SearchIcon />}>
        Nothing matches that filter.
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
    <EmptyState
      className="library-empty"
      icon={<BookIcon />}
      actions={
        <>
          <button className="primary" onClick={onAdd}>
            + New Music
          </button>
          <button className="tonal" onClick={onNewFolder}>
            New folder
          </button>
        </>
      }
    >
      Your library is empty. Tap <strong>+ New Music</strong> to search the public-domain catalogue or import a
      MusicXML/PDF file — anything you save shows up here. Use <strong>New folder</strong> to organise it.
    </EmptyState>
  );
}

// --- glyphs ------------------------------------------------------------------------
// (Folders draw their own folder silhouette in CSS — see `.lib-folder`.)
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
