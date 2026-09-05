import { Suspense, lazy, useEffect, useMemo, useState, type CSSProperties } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { ExpandIcon } from "../ui/icons.tsx";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useGeneratedSheets } from "./generatedSheets.ts";
import { useDocTitles } from "../state/useDocTitles.ts";
import { pieceKey } from "./libraryDocs.ts";
import { askSheetName } from "./nameOnSave.ts";
import { sheetMeasures, sheetToTimeline } from "../scales/sheet.ts";
import { scaleEngravingUnits } from "../scales/scaleEngraving.ts";
import { loadCachedServerDocs } from "./libraryCache.ts";
import { useTempo } from "../components/TempoSlider.tsx";
import type { ScoreMode } from "./useActiveScore.ts";
import type { SavedImport } from "../state/useImports.ts";
import { useSwipeBack } from "../ui/useSwipeBack.ts";
import { releaseReaderDoc } from "../state/useReaderSession.ts";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import { appLocale } from "../i18n.ts";

// Reuse the OMR notation renderer; lazy so OSMD stays out of the main bundle.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);
// Full-screen swipe-paged reader; lazy too — it pulls in its own OSMD.
const FullscreenScore = lazy(() =>
  import("./FullscreenScore.tsx").then((m) => ({ default: m.FullscreenScore })),
);
// In-app reader for external scans (IMSLP). Lazy: most scores are notation, not scans.
const ExternalScoreView = lazy(() =>
  import("./ExternalScoreView.tsx").then((m) => ({ default: m.ExternalScoreView })),
);
// In-app PDF reader for a scan captured into the app (native "Save to Tentacle"). Lazy
// — it pulls in pdf.js, which most sessions never touch.
const PdfReader = lazy(() => import("./PdfReader.tsx").then((m) => ({ default: m.PdfReader })));

/** The result of toggling a piece's repertoire membership from the detail view —
 *  lets a caller showing a repertoire list keep it in sync. */
/** Above this note count, parsing the MusicXML (osmd.load) is slow enough to freeze the
 *  detail view, so we skip the inline preview and go straight to the full-screen reader. */
const PREVIEW_MAX_NOTES = 1500;

const bigScorePlaceholder: CSSProperties = {
  // Buttons shrink-wrap to their content even as flex containers — stretch to the row.
  width: "100%",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
  textAlign: "center",
  minHeight: "22vh",
  // --md-sys-color-* is not a name this app defines (the tokens are --md-*), so this
  // always took the #8888 grey and never followed the theme or the skin.
  border: "1px dashed var(--md-outline)",
  borderRadius: 12,
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};

export type RepertoireChange =
  | { type: "added"; item: RepertoireItem }
  | { type: "removed"; id: number };

interface LibraryDetailProps {
  score: LibraryScore;
  onBack: () => void;
  onPractice: (score: LibraryScore, mode: ScoreMode) => void;
  /** Back-link label — defaults to "← Library"; set when opened from elsewhere
   *  (e.g. a profile's repertoire) so it points back where the user came from. */
  backLabel?: string;
  /** @deprecated The save-to-repertoire control is gone from this view; accepted (and
   *  ignored) so existing callers keep compiling until they drop it. */
  savedRepertoireId?: number;
  /** @deprecated No repertoire changes originate here any more — never fired. */
  onRepertoireChange?: (change: RepertoireChange) => void;
  /**
   * Open THE SHEET, not a page about the sheet (Ken's rule — the same one that retired the
   * live take's setup screen). Tapping a piece in your own library means "read this", so
   * that door opens the full-screen reader on mount and closing the reader goes straight
   * back to the grid: this page never shows. Everything it used to offer for a saved piece
   * now lives on the reader (Play along, ⚙ → Download MusicXML) or on the stage bar behind
   * it ("Score a recording", beside Play live).
   *
   * Off for the PREVIEW doors — search results and a profile's repertoire — where the piece
   * may not be yours yet and the page is still the place that says what it is (difficulty,
   * licence) and offers to save it. A scan (`kind: "external"`) ignores this: it has no
   * notation to engrave, so its own IMSLP flow stands.
   */
  straightToReader?: boolean;
}

export function LibraryDetail({
  score,
  onBack,
  onPractice,
  backLabel = "← Library",
  straightToReader = false,
}: LibraryDetailProps) {
  // Tempo state seeds the full-screen reader's Listen playback.
  const tempo = useTempo();
  // No confirm on this path even for a big score: the player asked for the sheet by tapping
  // the piece, and there is no page behind the reader for a "cancel" to land on.
  const [fullscreen, setFullscreen] = useState(
    () => straightToReader && score.kind !== "external",
  );
  const [externalOpen, setExternalOpen] = useState(false);
  // Native "Save to Tentacle" capture — pulls an IMSLP scan straight into the app and
  // reads it here, no local round-trip. `readingImport` opens the reader.
  const [readingImport, setReadingImport] = useState<SavedImport | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Left-edge swipe-right goes back to the library list, like every other pushed view —
  // this screen only had the "← Library" button. Disabled while the full-screen reader is
  // up: that surface uses horizontal swipes to turn pages, and it has its own ✕.
  useSwipeBack(fullscreen ? null : onBack);

  // ---- is this piece IN the library? ---------------------------------------------------
  // "Saved" gates the practice surfaces — play-along, grading, mark-up. An unsaved piece is
  // a PREVIEW: look, listen, download; saving is what makes it yours to practice and write
  // on. Three ways a piece is yours: it's in your repertoire, it's pinned for offline, or
  // you uploaded it (`source: "user"`). Membership is resolved HERE (cache first for an
  // instant answer, then the live list) rather than trusted from a caller — the search
  // screen doesn't know it, and the deprecated `savedRepertoireId` is deliberately not
  // consulted, so every open of the same piece answers the same way.
  const token = useCommunityAuth((s) => s.token);
  const username = useCommunityAuth((s) => s.user?.username ?? null);
  const offline = useDownloads((s) => s.list.some((d) => d.uid === score.uid));
  const [repId, setRepId] = useState<number | null>(null);
  useEffect(() => {
    setRepId(null);
    if (!token || !username) return;
    const match = (r: RepertoireItem) => r.source === score.source && r.ext_id === score.ext_id;
    const cached = loadCachedServerDocs(username)?.repertoire.find(match) ?? null;
    if (cached) setRepId(cached.id);
    let live = true;
    void community
      .repertoire(username)
      .then((r) => {
        if (!live) return;
        const hit = r.repertoire.find(match);
        setRepId(hit ? hit.id : null);
      })
      .catch(() => {}); // offline → the cached answer stands
    return () => {
      live = false;
    };
  }, [score.uid, score.source, score.ext_id, token, username]);
  // A generated fundamentals sheet is a fourth way a piece is yours: the player built
  // it on this device. It has no repertoire row and nothing to download, so without
  // this the reader would treat their own sheet as an unsaved PREVIEW and stand down
  // the mark-up layer — no fingerings on your own scales, which is half the point.
  const generated = useGeneratedSheets((s) =>
    score.source === "generated" ? (s.list.find((g) => g.id === score.ext_id) ?? null) : null,
  );
  const saved = repId != null || offline || score.source === "user" || generated != null;
  // A generated sheet is sounded from its own spec — there is no server timeline for it.
  const localTimeline = useMemo(
    () => (generated ? sheetToTimeline(generated.sheet) : undefined),
    [generated],
  );
  // …and engraved at drill width, not reading width: a two-bar scale on a full A4
  // page is a stave across the top eighth and blank paper under it.
  const drillUnits = useMemo(
    () => (generated ? scaleEngravingUnits(sheetMeasures(generated.sheet)) : undefined),
    [generated],
  );

  // ---- "Save to library" ---------------------------------------------------------------
  // ONE plain-named action that crosses the gate above. The substance is the offline pin
  // (works signed out, lands the piece in the library grid instantly, opens offline); a
  // repertoire add rides along when signed in, so the save also syncs across devices and
  // feeds the practice-set picker — the two halves the old separate buttons split apart.
  const [saveFailed, setSaveFailed] = useState(false);
  // The name the player gave this piece, if any — so the heading says what they just typed
  // at save time instead of the catalogue's title (the grid already lays this over the
  // merge; here it is read directly, because this view is handed the raw score).
  const ownTitle = useDocTitles((s) => s.titles[pieceKey(score.source, score.ext_id)]);
  const saveBusy = useDownloads((s) => s.busy === score.uid);
  /** Open the reader with the page-turns panel showing — set by a detail-page save. */
  const [reviewTurns, setReviewTurns] = useState(false);
  const saveToLibrary = async (): Promise<boolean> => {
    setSaveFailed(false);
    const ok = await useDownloads.getState().download(score);
    if (!ok) {
      setSaveFailed(true);
      return false;
    }
    // It is on the shelf now, so it gets the same naming step every other route in gets —
    // asked AFTER the pin, so a download that fails never asks for a name for nothing.
    // A catalogue title is not ours to rewrite, so the name is kept the way ⋯ Rename keeps
    // it: a local override laid over the merge (see bulkActions.renameDoc / useDocTitles).
    const named = askSheetName(score.title);
    if (named !== score.title) {
      useDocTitles.getState().retitle(pieceKey(score.source, score.ext_id), named);
    }
    if (token) {
      try {
        const item = await community.addRepertoire(token, {
          source: score.source,
          ext_id: score.ext_id,
          title: score.title,
          composer: score.composer ?? null,
          instrument: score.instrument ?? null,
          kind: score.kind ?? null,
          musicxml_url: score.musicxml_url,
        });
        setRepId(item.id);
      } catch {
        /* non-fatal — the piece is saved on this device either way */
      }
    }
    return true;
  };

  useEffect(() => tempo.reset(score.tempo_bpm), [score.uid, score.tempo_bpm, tempo.reset]); // eslint-disable-line react-hooks/exhaustive-deps

  const isExternal = score.kind === "external";
  const url = isExternal ? score.external_url ?? "#" : api.libraryMusicXmlUrl(score);

  /** The single entry point for an external (IMSLP) score.
   *
   *  On iOS this opens IMSLP inside the native capture webview: the player clears
   *  IMSLP's own gate and picks a score, and the download comes straight back into the
   *  app (PDF → local reader, MusicXML → gradeable) with no trip through Files. Off
   *  iOS there's no native capture, so it falls back to reading IMSLP in the sandboxed
   *  iframe — one button either way, rather than making the player choose. */
  const onOpenImslp = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const [{ presentImslpCapture }, { captureBytes }, { pdfMeta }, { deleteFileAt, readFileBytes }] =
        await Promise.all([
          import("./imslpCapture.ts"),
          import("./importCapture.ts"),
          import("./pdfjs.ts"),
          import("../state/fileBytes.ts"),
        ]);
      const outcome = await presentImslpCapture(url, score.title);
      if (outcome === null) {
        setExternalOpen(true); // no native capture on this platform — read it in-page
        return;
      }
      if (outcome.status !== "saved") return; // saved-to-Files / cancelled
      try {
        // The download comes back as a FILE. Reading it here streams the bytes in as one
        // ArrayBuffer; the scan never becomes a JavaScript string, which is what used to
        // take the app down on anything the size of a real IMSLP scan.
        const bytes = outcome.bytes ?? (outcome.path ? await readFileBytes(outcome.path) : null);
        if (!bytes) {
          setSaveError("Couldn't read the downloaded score.");
          return;
        }
        // Asked once the download is safely in hand — the IMSLP work's title is a far
        // better preset than the file IMSLP hands back, and the player is picking a
        // PART ("Violin I", "Piano reduction"), which is exactly what they'd retitle.
        const named = askSheetName(score.title);
        const res = await captureBytes(
          bytes,
          outcome.filename ?? `${score.title}.pdf`,
          {
            title: named,
            composer: score.composer,
            source: "imslp",
            ext_id: score.ext_id,
            workUid: score.uid,
            externalUrl: score.external_url,
            license: score.license,
          },
          pdfMeta,
          outcome.path,
        );
        if (res.savedImport) setReadingImport(res.savedImport);
        else if (res.error) setSaveError(res.error);
      } finally {
        // The native side deliberately stops tracking the download once it hands the path
        // over, so clearing it is ours — imported, failed, or unreadable, nothing else will.
        if (outcome.path) await deleteFileAt(outcome.path);
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Couldn't save the score.");
    } finally {
      setSaving(false);
    }
  };

  // Full screen renders the WHOLE score, which is a multi-second layout on a big piece
  // (the preview above only draws the first page). Warn first so the wait + "can't leave
  // until it's done" is expected, then open. Small scores open straight away.
  const requestFullscreen = () => {
    const big = (score.n_notes ?? 0) > 2000;
    if (
      big &&
      !window.confirm(
        "This is a large score — it can take a while to render, and you can't leave the reader until it finishes. Open full screen?",
      )
    ) {
      return;
    }
    setFullscreen(true);
  };
  const meta = [
    score.composer,
    score.instrument,
    score.is_solo ? "Solo" : null,
    score.genre,
    score.n_notes ? `${score.n_notes} notes` : null,
    // A published grade and a guess from the notation are different claims, so the
    // line says which one this is rather than letting an estimate pass for a
    // syllabus grade. Only an estimate is qualified — a real grade just states itself.
    score.difficulty_label
      ? `${score.difficulty_label}${score.difficulty_grade ? ` (grade ${score.difficulty_grade}` : ""}${
          score.difficulty_grade
            ? score.difficulty_source === "algorithm" || score.difficulty_source == null
              ? ", estimated)"
              : ")"
            : ""
        }`
      : null,
    score.source,
  ]
    .filter(Boolean)
    .join(" · ");
  // Functional verification view of the algorithmic difficulty (see difficulty.py):
  // the 0-100 value + per-skill sub-scores, so the scorer can be eyeballed on real
  // pieces in-app. Plain text on purpose — styling is deferred.
  const diffScores = score.difficulty_subscores
    ? Object.entries(score.difficulty_subscores)
    : [];

  return (
    <div className="panel">
      <div className="row">
        <button className="text-btn" onClick={onBack}>
          {backLabel}
        </button>
        {score.license && <span className="hint">{score.license}</span>}
      </div>

      <h2 className="library-title">{ownTitle || score.title}</h2>
      {meta && <p className="hint">{meta}</p>}
      {score.difficulty != null && (
        <p className="hint">
          Difficulty {score.difficulty}/100
          {diffScores.length > 0 &&
            " · " + diffScores.map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}
        </p>
      )}

      {/* The save-to-library CTA, top and prominent on an unsaved piece: saving is the ONE
          action that turns a preview into a practice piece, so it sits where the eye lands —
          not buried in the actions row. Saved pieces get a quiet confirmation instead. */}
      {!isExternal && !saved && (
        <div style={{ margin: "6px 0 10px" }}>
          <button
            className="primary"
            disabled={saveBusy}
            onClick={() =>
              void saveToLibrary().then((ok) => {
                if (!ok) return;
                // The save-time step: open the reader on the fresh piece with its default
                // page turns showing — a one-glance accept, never a gate (see the design in
                // FullscreenScore.reviewPageTurnsOnOpen).
                setReviewTurns(true);
                setFullscreen(true);
              })
            }
          >
            {saveBusy ? "Saving…" : saveFailed ? "Couldn’t save — retry" : "＋ Save to library"}
          </button>
        </div>
      )}
      {!isExternal && saved && <p className="hint">✓ In your library</p>}

      {isExternal ? (
        // A scan (IMSLP). There's no notation to engrave, play or grade — but it can still be
        // READ without being thrown out of the app into Safari.
        <div className="external-score">
          {/* ONE button. Browsing IMSLP and saving from it are the same journey — you
              can't save a score you haven't found yet — so splitting them into "read"
              and "save" only made the player pick before they had anything to pick. */}
          <button
            className="primary download-link"
            disabled={saving}
            onClick={() => void onOpenImslp()}
          >
            {saving ? "Opening…" : `Open ${score.source.toUpperCase()}`}
          </button>
          <p className="hint">
            Find the score you want on {score.source.toUpperCase()} — once it's open you can save
            it into Tentacle to read here, or to your device. These are public-domain scans, not
            digital notation, so they can be read but not played or scored.
          </p>
          {saveError && <p className="form-error">{saveError}</p>}
          {externalOpen && (
            <Suspense fallback={null}>
              <ExternalScoreView
                url={url}
                title={score.title}
                source={score.source}
                onClose={() => setExternalOpen(false)}
              />
            </Suspense>
          )}
          {readingImport && (
            <Suspense fallback={null}>
              <PdfReader
                importId={readingImport.id}
                title={readingImport.title}
                onClose={() => {
                  // Free the decode, not just the UI. The reader pins its decoded PdfDoc and
                  // raster blobs in the session store on open; nothing here ever released them,
                  // so every scan read from a detail page leaked a full decode for the life of
                  // the process. See `releaseReaderDoc`.
                  releaseReaderDoc(readingImport.id);
                  setReadingImport(null);
                }}
              />
            </Suspense>
          )}
        </div>
      ) : (
        <>
          <div className="row">
            <button
              className="text-btn"
              onClick={requestFullscreen}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <ExpandIcon size={18} />
              Full screen
            </button>
          </div>

          {/* The preview is UNMOUNTED while the reader is open: both OSMD instances create
              a div id="osmdCanvasPage1", and OSMD re-parents its cursor by a DOCUMENT-WIDE
              getElementById — so the reader's playback line would jump into the preview
              (and vanish) the first time it moved back to page 1. Also saves a second OSMD. */}
          {fullscreen ? null : (score.n_notes ?? 0) > PREVIEW_MAX_NOTES ? (
            // A large score's MusicXML is slow to even PARSE (osmd.load is synchronous),
            // which froze the whole detail view — including the back button. Skip the
            // inline preview entirely and send big pieces straight to full screen.
            <button className="score-wrap" style={bigScorePlaceholder} onClick={requestFullscreen}>
              <ExpandIcon size={36} />
              <span style={{ fontWeight: 600 }}>Large score ({score.n_notes?.toLocaleString(appLocale())} notes)</span>
              <span className="hint">Open full screen to view — it renders once, then it&apos;s cached.</span>
            </button>
          ) : (
            <Suspense fallback={<NotationSkeleton />}>
              <ScoreView
                musicXmlUrl={url}
                flaggedMeasures={[]}
                // A first-page-only preview so browsing never freezes on a mid-size score;
                // reading the whole piece happens in full screen.
                previewOnly
                onRequestFullscreen={requestFullscreen}
              />
            </Suspense>
          )}

          {fullscreen && (
            <Suspense fallback={null}>
              <FullscreenScore
                musicXmlUrl={url}
                downloadUrl={url}
                listen={{
                  target: { source: score.source, id: score.ext_id },
                  title: score.title,
                  tempoMap: tempo.tempoMap ?? undefined,
                  timeline: localTimeline,
                }}
                drillUnits={drillUnits}
                saved={saved}
                onSave={saveToLibrary}
                reviewPageTurnsOnOpen={reviewTurns}
                onPlayAlong={() => onPractice(score, "live")}
                onClose={() => {
                  setReviewTurns(false);
                  setFullscreen(false);
                  // Opened straight into the reader — there is no page behind it, so ✕ is
                  // the way back to the library grid.
                  if (straightToReader) onBack();
                }}
              />
            </Suspense>
          )}

          <div className="library-actions">
            {/* Practicing is for pieces you've SAVED — an unsaved piece is a preview (look,
                listen, download). The gate is what gives "save to library" its meaning; the
                hint says how to cross it. Download/offline stay: pinning offline IS the save. */}
            {saved ? (
              <>
                {/* Both ways to play the piece live together on the right; the file
                    actions (download, offline pin) keep the left. */}
                <div className="library-actions-play">
                  <button className="primary library-play" onClick={() => onPractice(score, "live")}>
                    Play along live
                  </button>
                  <button
                    className="tonal library-score-upload"
                    onClick={() => onPractice(score, "upload")}
                  >
                    Score a recording
                  </button>
                </div>
                <div className="library-actions-secondary">
                  <a className="text-btn" href={url} target="_blank" rel="noreferrer" download>
                    Download
                  </a>
                  <DownloadButton score={score} />
                </div>
              </>
            ) : (
              <>
                <p className="hint">
                  This is a preview — “＋ Save to library” above unlocks play-along, grading
                  and mark-up.
                </p>
                <div className="library-actions-secondary">
                  <a className="text-btn" href={url} target="_blank" rel="noreferrer" download>
                    Download
                  </a>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Pin a piece for offline use (MusicXML + timeline) via useDownloads, with state. */
function DownloadButton({ score }: { score: LibraryScore }) {
  const downloaded = useDownloads((s) => s.list.some((d) => d.uid === score.uid));
  const busy = useDownloads((s) => s.busy === score.uid);
  const progress = useDownloads((s) => (s.busy === score.uid ? s.progress : 0));
  const download = useDownloads((s) => s.download);
  const remove = useDownloads((s) => s.remove);
  const [failed, setFailed] = useState(false);
  if (score.kind === "external") return null; // PDF-only links have no in-app music to pin
  const onClick = async () => {
    if (downloaded) return void remove(score.uid);
    setFailed(false);
    if (!(await download(score))) setFailed(true);
  };
  const pct = Math.round(progress * 100);
  return (
    <button className="text-btn" onClick={onClick} disabled={busy} style={{ position: "relative" }}>
      {busy ? `Saving… ${pct}%` : downloaded ? "Saved offline ✓" : failed ? "Retry" : "Save offline"}
      {busy && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            left: 0,
            bottom: 0,
            height: 2,
            width: `${pct}%`,
            background: "var(--accent, #2563eb)",
            transition: "width 0.2s ease",
          }}
        />
      )}
    </button>
  );
}
