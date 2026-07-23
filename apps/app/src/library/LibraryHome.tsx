import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { LibraryScore } from "../api/client.ts";
import { community } from "../api/community.ts";
import { deleteImport } from "../api/imports.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { useLibraryDocs, type LibraryDoc } from "./useLibraryDocs.ts";
import { captureFile } from "./importCapture.ts";
import { ROOT_TARGET } from "./dragToFolder.ts";
import { useFolderDrag } from "./useFolderDrag.ts";
import {
  FOLDER_COLORS,
  useLibraryFolders,
  type FolderColor,
  type LibraryFolder,
} from "../state/useLibraryFolders.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useImports } from "../state/useImports.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useReaderSession } from "../state/useReaderSession.ts";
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

/**
 * The Library tab — a GoodNotes-style home for the player's saved sheet music:
 * folders and documents in a grid. Tapping a folder drills in; tapping a document
 * opens it (a scan in the PDF reader, a MusicXML score in LibraryDetail). "+ New Music"
 * is where music comes from — it first asks how you want to add (search the catalogue,
 * import a file, or scan a paper page), then opens the matching screen. Folders are a local organisation layer
 * (see useLibraryFolders); a document can be filed into one without moving the underlying file.
 */
export function LibraryHome({ onPractice }: LibraryHomeProps) {
  const { docs, loading, refresh } = useLibraryDocs();
  const folders = useLibraryFolders((s) => s.folders);
  const membership = useLibraryFolders((s) => s.membership);
  const createFolder = useLibraryFolders((s) => s.create);
  const assign = useLibraryFolders((s) => s.assign);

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
  const [detail, setDetail] = useState<{ score: LibraryScore; repertoireId?: number } | null>(null);
  // The open card menu ("folder:<id>" | "doc:<key>"), and the move-to-folder target.
  const [menu, setMenu] = useState<string | null>(null);
  const [moving, setMoving] = useState<LibraryDoc | null>(null);
  const [query, setQuery] = useState("");

  // Scanned-PDF reader lives in the module store so a tab bounce doesn't drop it.
  const reading = useReaderSession((s) => s.open);
  const openReader = useReaderSession((s) => s.openReader);
  const closeReader = useReaderSession((s) => s.closeReader);

  // Drag a document tile onto a folder to file it there — or onto the "← Library"
  // breadcrumb (registered as the root target) to move it back out of a folder.
  const drag = useFolderDrag((docKey, targetId) =>
    assign(docKey, targetId === ROOT_TARGET ? null : targetId),
  );
  const setRootTarget = useCallback(
    (n: HTMLElement | null) => drag.setTarget(ROOT_TARGET, n),
    [drag.setTarget],
  );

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

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs) {
      const id = membership[d.key];
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    }
    return m;
  }, [docs, membership]);

  const q = query.trim().toLowerCase();
  const matches = (text: string | null | undefined) => !q || (text ?? "").toLowerCase().includes(q);

  const visibleFolders = useMemo(() => {
    if (folderId) return [];
    return [...folders]
      .filter((f) => matches(f.name))
      .sort((a, b) => Number(b.favorite ?? false) - Number(a.favorite ?? false) || a.createdAt - b.createdAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folders, folderId, q]);

  const visibleDocs = useMemo(
    () => docs.filter((d) => folderOf(d) === folderId && (matches(d.title) || matches(d.composer))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docs, membership, folders, folderId, q],
  );

  const openDoc = (doc: LibraryDoc) => {
    setMenu(null);
    if (doc.kind === "pdf" && doc.scan) {
      openReader(doc.scan);
    } else if (doc.score) {
      track("piece_opened", { source: doc.score.source, from: "library" });
      setDetail({ score: doc.score, repertoireId: doc.repertoireId });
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
          savedRepertoireId={detail.repertoireId}
          onBack={() => {
            setDetail(null);
            refresh();
          }}
          onPractice={onPractice}
          onRepertoireChange={() => refresh()}
        />
      </Suspense>
    );
  }

  const current = folderId ? folders.find((f) => f.id === folderId) ?? null : null;
  const folderItemCount = current ? counts.get(current.id) ?? 0 : 0;
  const empty = visibleFolders.length === 0 && visibleDocs.length === 0;

  return (
    <div className="panel library-home">
      <div className="row library-home-head">
        <div>
          {current ? (
            <>
              <button
                ref={setRootTarget}
                className={["text-btn library-crumb", drag.overId === ROOT_TARGET ? "drop-over" : ""].join(" ")}
                onClick={() => setFolderId(null)}
                aria-label="Back to Library"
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
        <EmptyState
          inFolder={!!current}
          filtered={!!q}
          onAdd={() => setNewMode("choose")}
          onNewFolder={onNewFolder}
        />
      ) : (
        <>
          {/* Folders and documents get their own grids so the shorter folder tiles
              never share a row with the taller paper document covers. */}
          {visibleFolders.length > 0 && (
            <div className="library-grid">
              {visibleFolders.map((f) => (
                <FolderTile
                  key={f.id}
                  folder={f}
                  count={counts.get(f.id) ?? 0}
                  menuOpen={menu === `folder:${f.id}`}
                  dropOver={drag.overId === f.id}
                  setTarget={drag.setTarget}
                  onOpen={() => setFolderId(f.id)}
                  onMenu={() => setMenu(menu === `folder:${f.id}` ? null : `folder:${f.id}`)}
                  closeMenu={() => setMenu(null)}
                />
              ))}
            </div>
          )}
          {visibleDocs.length > 0 && (
            <div className="library-grid">
              {visibleDocs.map((d) => (
                <DocTile
                  key={d.key}
                  doc={d}
                  menuOpen={menu === `doc:${d.key}`}
                  dragging={drag.dragDoc?.key === d.key}
                  onLift={drag.startPress}
                  onOpen={() => openDoc(d)}
                  onMenu={() => setMenu(menu === `doc:${d.key}` ? null : `doc:${d.key}`)}
                  onMove={() => {
                    setMenu(null);
                    setMoving(d);
                  }}
                  onRemove={() => {
                    setMenu(null);
                    void removeDoc(d, refresh);
                  }}
                />
              ))}
            </div>
          )}
        </>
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

      {/* The lifted document, floating under the finger while it's dragged onto a folder.
          Positioned imperatively by the hook, so this doesn't re-render as it moves. */}
      {drag.dragDoc && (
        <div className="lib-drag-ghost" ref={drag.setGhostRef} aria-hidden="true">
          <span className="lib-face lib-doc lib-drag-cover" data-kind={drag.dragDoc.kind}>
            <span className="lib-doc-cover">
              {drag.dragDoc.kind === "pdf" ? <PageGlyph /> : <NoteGlyph />}
            </span>
          </span>
          <span className="lib-drag-name">{drag.dragDoc.title}</span>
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

function FolderTile({
  folder,
  count,
  menuOpen,
  dropOver,
  setTarget,
  onOpen,
  onMenu,
  closeMenu,
}: {
  folder: LibraryFolder;
  count: number;
  menuOpen: boolean;
  dropOver: boolean;
  setTarget: (id: string, node: HTMLElement | null) => void;
  onOpen: () => void;
  onMenu: () => void;
  closeMenu: () => void;
}) {
  const rename = useLibraryFolders((s) => s.rename);
  const recolor = useLibraryFolders((s) => s.recolor);
  const toggleFav = useLibraryFolders((s) => s.toggleFavorite);
  const remove = useLibraryFolders((s) => s.remove);

  // Register the folder face as a drop target so a dragged document can be filed here.
  const faceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setTarget(folder.id, faceRef.current);
    return () => setTarget(folder.id, null);
  }, [folder.id, setTarget]);

  return (
    <div className={["lib-tile", dropOver ? "drop-over" : ""].join(" ")}>
      <button
        ref={faceRef}
        className={["lib-face", "lib-folder", count === 0 ? "is-empty" : ""].join(" ")}
        data-color={folder.color}
        onClick={onOpen}
        aria-label={`Open folder ${folder.name}`}
      >
        {/* A folder drawn in layers so it reads with real depth: a shaded back
            panel with a raised tab, sheets of music paper peeking out, and a
            lit front pocket over the top. All decorative — see `.lib-folder`.
            An empty folder drops the paper and the front closes flat over the
            back (`.is-empty`), so it reads as a shut, empty folder; adding the
            first item reveals the paper peeking out of an open pocket. */}
        <span className="lib-folder-back" aria-hidden="true" />
        {count > 0 && <span className="lib-folder-papers" aria-hidden="true" />}
        <span className="lib-folder-front" aria-hidden="true" />
        {folder.favorite && <span className="lib-star" aria-hidden="true">★</span>}
      </button>
      <div className="lib-cap">
        <span className="lib-name" title={folder.name}>
          {folder.name}
        </span>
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
              if (window.confirm(`Delete the folder “${folder.name}”? Its documents move back to the library.`))
                remove(folder.id);
            }}
          >
            Delete folder
          </button>
        </div>
      )}
    </div>
  );
}

function DocTile({
  doc,
  menuOpen,
  dragging,
  onLift,
  onOpen,
  onMenu,
  onMove,
  onRemove,
}: {
  doc: LibraryDoc;
  menuOpen: boolean;
  dragging: boolean;
  onLift: (e: ReactPointerEvent, doc: LibraryDoc) => void;
  onOpen: () => void;
  onMenu: () => void;
  onMove: () => void;
  onRemove: () => void;
}) {
  return (
    <div className={["lib-tile", dragging ? "dragging" : ""].join(" ")}>
      <button
        className="lib-face lib-doc"
        data-kind={doc.kind}
        onClick={onOpen}
        onPointerDown={(e) => onLift(e, doc)}
      >
        <span className="lib-doc-cover" aria-hidden="true">
          {doc.kind === "pdf" ? <PageGlyph /> : <NoteGlyph />}
        </span>
        <span className="lib-kindtag">{doc.kind === "pdf" ? "Scan" : "Score"}</span>
        {doc.offline && <span className="lib-badge" title="Saved offline">Offline</span>}
      </button>
      <div className="lib-cap">
        <span className="lib-name" title={doc.title}>
          {doc.title}
        </span>
        <button className="lib-menu-btn" aria-label={`${doc.title} options`} onClick={onMenu}>
          ⋯
        </button>
      </div>
      {doc.composer && <span className="lib-sub">{doc.composer}</span>}

      {menuOpen && (
        <div className="lib-menu" role="menu">
          <button role="menuitem" onClick={onOpen}>
            Open
          </button>
          <button role="menuitem" onClick={onMove}>
            Move to folder…
          </button>
          <button role="menuitem" className="lib-menu-danger" onClick={onRemove}>
            {doc.origin === "scan" || doc.origin === "import" ? "Delete" : "Remove"}
          </button>
        </div>
      )}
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

function EmptyState({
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
  if (filtered) return <p className="hint library-empty">Nothing matches that filter.</p>;
  if (inFolder)
    return (
      <p className="hint library-empty">
        This folder is empty. Back in the library, press and hold a document and drag it onto this folder — or open
        its ⋯ menu and choose <strong>Move to folder…</strong>.
      </p>
    );
  return (
    <div className="library-empty">
      <p className="hint">
        Your library is empty. Tap <strong>+ New Music</strong> to search the public-domain catalogue or import a
        MusicXML/PDF file — anything you save shows up here. Use <strong>New folder</strong> to organise it.
      </p>
      <div className="library-empty-actions">
        <button className="primary" onClick={onAdd}>
          + New Music
        </button>
        <button className="tonal" onClick={onNewFolder}>
          New folder
        </button>
      </div>
    </div>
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
