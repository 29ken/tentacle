import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { api, type LibraryScore, type ScorePart } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { TempoSlider, sectionLabel, useTempo } from "../components/TempoSlider.tsx";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { mergeTimelines, playTimelineFromResponse, type PlayTimeline } from "../live/timeline.ts";
import type { ScoreMode } from "./useActiveScore.ts";

// Reuse the OMR notation renderer; lazy so OSMD stays out of the main bundle.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);
// Full-screen swipe-paged reader; lazy too — it pulls in its own OSMD.
const FullscreenScore = lazy(() =>
  import("./FullscreenScore.tsx").then((m) => ({ default: m.FullscreenScore })),
);

/** The result of toggling a piece's repertoire membership from the detail view —
 *  lets a caller showing a repertoire list keep it in sync. */
/** Above this note count, parsing the MusicXML (osmd.load) is slow enough to freeze the
 *  detail view, so we skip the inline preview and go straight to the full-screen reader. */
const PREVIEW_MAX_NOTES = 1500;

const bigScorePlaceholder: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
  textAlign: "center",
  minHeight: "22vh",
  border: "1px dashed var(--md-sys-color-outline, #8888)",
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
  /** Repertoire row id when the caller already knows this piece is in the viewer's
   *  repertoire (e.g. opened from their own profile) — shows it as saved and lets
   *  them remove it from here, instead of inviting a duplicate add. */
  savedRepertoireId?: number;
  /** Fired after the viewer adds or removes this piece from their repertoire. */
  onRepertoireChange?: (change: RepertoireChange) => void;
}

export function LibraryDetail({
  score,
  onBack,
  onPractice,
  backLabel = "← Library",
  savedRepertoireId,
  onRepertoireChange,
}: LibraryDetailProps) {
  // Listen preview is a disclosure: the "Listen" button reveals a panel with the
  // tempo slider(s), an instrument-part picker, and a Play button. Opening it (or
  // turning on another part) fetches that part's notes from the server.
  const tempo = useTempo();
  const [previewing, setPreviewing] = useState(false); // Play is sounding
  const [fullscreen, setFullscreen] = useState(false);
  const [listenOpen, setListenOpen] = useState(false); // panel revealed
  const [parts, setParts] = useState<ScorePart[] | null>(null);
  // Which instrument parts the player has turned on — their notes play together.
  const [selectedParts, setSelectedParts] = useState<number[]>([]);
  // The combined timeline of the selected parts (what the Play button sounds).
  const [partTimeline, setPartTimeline] = useState<PlayTimeline | null>(null);
  const [partLoading, setPartLoading] = useState(false);
  const [partError, setPartError] = useState<string | null>(null);
  // Playback line on the notation + tap/drag-to-seek (starts the preview there).
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);
  // Per-part timeline cache so flipping parts (or reopening the panel) doesn't refetch.
  const partCacheRef = useRef<Map<number, PlayTimeline>>(new Map());

  useEffect(() => tempo.reset(score.tempo_bpm), [score.uid, score.tempo_bpm, tempo.reset]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset the Listen panel when the piece changes (the detail view is reused).
  useEffect(() => {
    listenRef.current?.stop();
    setListenOpen(false);
    setParts(null);
    setSelectedParts([]);
    setPartTimeline(null);
    setPartError(null);
    partCacheRef.current.clear();
  }, [score.uid]);

  // Fetch one part's notes (omit `part` for the default soloist on first open) and
  // cache it. Returns the part index it resolved to — the server reports the default
  // soloist's index on the no-arg first fetch — so the caller can select it.
  const fetchPart = useCallback(
    async (part?: number): Promise<number> => {
      const data = await api.getTimeline({ source: score.source, id: score.ext_id }, part);
      const tl = playTimelineFromResponse(score.title, data);
      if (data.parts) setParts(data.parts);
      const idx = data.part_index ?? part ?? 0;
      partCacheRef.current.set(idx, tl);
      return idx;
    },
    [score.source, score.ext_id, score.title],
  );

  // Rebuild the combined timeline (and re-seed the tempo sliders) from the cached
  // notes of the given parts. All indices must already be fetched/cached.
  const rebuildTimeline = useCallback(
    (indices: number[]) => {
      const tls = indices
        .map((i) => partCacheRef.current.get(i))
        .filter((t): t is PlayTimeline => t != null);
      if (tls.length === 0) {
        setPartTimeline(null);
        return;
      }
      const merged = mergeTimelines(tls, score.title);
      setPartTimeline(merged);
      tempo.adopt(merged);
    },
    [score.title, tempo.adopt],
  );

  // First open: load the default soloist part and select it.
  const loadInitial = useCallback(async () => {
    setPartError(null);
    setPartLoading(true);
    try {
      const idx = await fetchPart();
      setSelectedParts([idx]);
      rebuildTimeline([idx]);
    } catch (e) {
      setPartError(e instanceof Error ? e.message : String(e));
    } finally {
      setPartLoading(false);
    }
  }, [fetchPart, rebuildTimeline]);

  const toggleListen = () => {
    if (listenOpen) {
      listenRef.current?.stop();
      setListenOpen(false);
    } else {
      setListenOpen(true);
      if (!partTimeline && !partLoading) void loadInitial();
    }
  };

  // Turn a part on or off. Playing parts sound together; at least one must stay on.
  const togglePart = async (part: number, on: boolean) => {
    listenRef.current?.stop();
    if (!on) {
      if (selectedParts.length <= 1) return; // keep at least one part playing
      const next = selectedParts.filter((p) => p !== part);
      setSelectedParts(next);
      rebuildTimeline(next);
      return;
    }
    if (selectedParts.includes(part)) return;
    const next = [...selectedParts, part];
    setSelectedParts(next);
    setPartError(null);
    if (!partCacheRef.current.has(part)) {
      setPartLoading(true);
      try {
        await fetchPart(part);
      } catch (e) {
        setPartError(e instanceof Error ? e.message : String(e));
        setSelectedParts(selectedParts); // roll back the failed add
        return;
      } finally {
        setPartLoading(false);
      }
    }
    rebuildTimeline(next);
  };

  const isExternal = score.kind === "external";
  const url = isExternal ? score.external_url ?? "#" : api.libraryMusicXmlUrl(score);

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
  return (
    <div className="panel">
      <div className="row">
        <button className="text-btn" onClick={onBack}>
          {backLabel}
        </button>
        {score.license && <span className="hint">{score.license}</span>}
      </div>

      <h2 className="library-title">{score.title}</h2>
      {score.composer && <p className="album-composer">{score.composer}</p>}
      <div className="library-card-tags library-detail-tags">
        {isExternal ? (
          <span className="tag-chip">PDF</span>
        ) : (
          <span className="tag-chip tag-play">Playable</span>
        )}
        {score.is_solo && <span className="tag-chip tag-solo">Solo</span>}
        {score.instrument && <span className="tag-chip">{score.instrument}</span>}
        {score.genre && <span className="tag-chip">{score.genre}</span>}
        {score.n_notes ? (
          <span className="tag-chip">{score.n_notes.toLocaleString()} notes</span>
        ) : null}
        <span className="tag-chip">{score.source}</span>
      </div>

      <SaveToRepertoire
        score={score}
        savedId={savedRepertoireId}
        onChange={onRepertoireChange}
      />

      {isExternal ? (
        // PDF scans (e.g. IMSLP) can't be rendered or scored in-app — link out.
        <div className="external-score">
          <div className="omr-status">
            <span>📄 This is a PDF scan on {score.source.toUpperCase()} — not playable in-app.</span>
          </div>
          <a className="primary download-link" href={url} target="_blank" rel="noreferrer">
            Open on {score.source.toUpperCase()} ↗
          </a>
          <p className="hint">
            IMSLP hosts public-domain PDF scans, not digital notation, so it can't be rendered or
            scored here. Open the page to view or download the PDF.
          </p>
        </div>
      ) : (
        <>
          <div className="row">
            <button className="text-btn" onClick={requestFullscreen}>
              ⛶ Full screen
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
              <span style={{ fontSize: "1.6rem" }}>⛶</span>
              <span style={{ fontWeight: 600 }}>Large score ({score.n_notes?.toLocaleString()} notes)</span>
              <span className="hint">Open full screen to view — it renders once, then it&apos;s cached.</span>
            </button>
          ) : (
            <Suspense
              fallback={
                <div className="omr-status">
                  <span className="spinner" /> Loading notation…
                </div>
              }
            >
              <ScoreView
                musicXmlUrl={url}
                flaggedMeasures={[]}
                cursorBeat={listenBeat}
                // A first-page-only preview so browsing never freezes on a mid-size score;
                // reading the whole piece happens in full screen.
                previewOnly
                onRequestFullscreen={requestFullscreen}
                // Tap/drag a note to play from there — only once the panel's loaded a part.
                onSeekBeat={partTimeline ? (b) => listenRef.current?.playFrom(b) : undefined}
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
                }}
                onPlayAlong={() => onPractice(score, "live")}
                onScore={() => onPractice(score, "upload")}
                onClose={() => setFullscreen(false)}
              />
            </Suspense>
          )}

          <div className="library-actions">
            <button className="primary library-play" onClick={() => onPractice(score, "live")}>
              Play along live
            </button>
            <div className="library-actions-secondary">
              <button className="tonal" aria-expanded={listenOpen} onClick={toggleListen}>
                {listenOpen ? "Hide listen" : "Listen"}
              </button>
              <button className="tonal" onClick={() => onPractice(score, "upload")}>
                Score a recording
              </button>
              <a className="text-btn" href={url} target="_blank" rel="noreferrer" download>
                Download
              </a>
              <DownloadButton score={score} />
            </div>
          </div>

          {listenOpen && (
            <div className="listen-panel">
              {partLoading && !partTimeline ? (
                <div className="omr-status">
                  <span className="spinner" /> Loading preview…
                </div>
              ) : partError ? (
                <span className="status-bad">{partError}</span>
              ) : (
                <>
                  {tempo.sections?.map((s, i) => (
                    <TempoSlider
                      key={s.beat}
                      bpm={s.bpm}
                      onChange={(b) => tempo.setSectionBpm(i, b)}
                      scoreBpm={s.scoreBpm}
                      label={
                        tempo.sections!.length > 1
                          ? sectionLabel(i, s.beat, tempo.meter.beatsPerMeasure, tempo.meter.pickupBeats)
                          : "Tempo"
                      }
                      disabled={previewing}
                    />
                  ))}
                  <PartPicker
                    parts={parts}
                    selected={selectedParts}
                    disabled={previewing || partLoading}
                    onToggle={togglePart}
                  />
                  <ListenButton
                    ref={listenRef}
                    timeline={partTimeline}
                    title={score.title}
                    label="Play"
                    tempoMap={tempo.tempoMap ?? undefined}
                    onBeat={setListenBeat}
                    onPlayingChange={setPreviewing}
                    disabled={!partTimeline}
                  />
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The Listen panel's "which parts play" control: a checklist when the piece has
 *  several instrument parts (violin part, piano part, …) so the player can hear any
 *  combination at once, or a plain label when it's a single part. At least one part
 *  always stays selected. Hidden until the parts list has loaded. */
function PartPicker({
  parts,
  selected,
  disabled,
  onToggle,
}: {
  parts: ScorePart[] | null;
  selected: number[];
  disabled?: boolean;
  onToggle: (part: number, on: boolean) => void;
}) {
  if (!parts || parts.length === 0) return null;
  if (parts.length === 1) {
    return <p className="hint">Playing: {parts[0].name} part</p>;
  }
  const selectedSet = new Set(selected);
  return (
    <fieldset className="listen-parts">
      <legend className="hint">Parts to play</legend>
      {parts.map((p) => {
        const on = selectedSet.has(p.index);
        // Don't let the player uncheck the last part — something must play.
        const lockedOn = on && selected.length === 1;
        return (
          <label key={p.index} className="listen-part-option">
            <input
              type="checkbox"
              checked={on}
              disabled={disabled || lockedOn}
              onChange={(e) => onToggle(p.index, e.target.checked)}
            />
            <span>{p.name} part</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** "Save to repertoire" — a toggle that adds this library score to the signed-in
 *  player's repertoire (shown on their public profile, feeds the practice-set
 *  picker), or removes it again once saved. Signed out, it points the player to
 *  the Account tab to sign in. */
function SaveToRepertoire({
  score,
  savedId,
  onChange,
}: {
  score: LibraryScore;
  /** Repertoire row id if this piece is already saved (enables removing it). */
  savedId?: number;
  onChange?: (change: RepertoireChange) => void;
}) {
  const token = useCommunityAuth((s) => s.token);
  // The repertoire row id once known — seeded by the caller, or returned from an
  // add. null = not in the repertoire, so the button adds rather than removes.
  const [id, setId] = useState<number | null>(savedId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Transient flag that drives the firework + "Added" flourish on a fresh save.
  const [celebrate, setCelebrate] = useState(false);

  // Clear the flourish a few seconds after it fires so it doesn't linger.
  useEffect(() => {
    if (!celebrate) return;
    const t = window.setTimeout(() => setCelebrate(false), 2600);
    return () => window.clearTimeout(t);
  }, [celebrate]);

  const add = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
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
      setId(item.id);
      onChange?.({ type: "added", item });
      setCelebrate(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!token || id == null) return;
    setBusy(true);
    setError(null);
    try {
      await community.removeRepertoire(token, id);
      onChange?.({ type: "removed", id });
      setId(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!token) {
    return <p className="hint">Sign in (Account tab) to save this to your repertoire.</p>;
  }
  const saved = id != null;
  return (
    <div className="library-repertoire-save">
      <span className="repertoire-btn-wrap">
        <button className="tonal" onClick={saved ? remove : add} disabled={busy}>
          {busy
            ? saved
              ? "Removing…"
              : "Saving…"
            : saved
              ? "★ In your repertoire — tap to remove"
              : "☆ Add to repertoire"}
        </button>
        {celebrate && (
          <span className="repertoire-firework" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => {
              const angle = (i / 12) * Math.PI * 2;
              return (
                <i
                  key={i}
                  style={
                    {
                      "--dx": `${Math.cos(angle) * 38}px`,
                      "--dy": `${Math.sin(angle) * 38}px`,
                      "--ci": i,
                    } as React.CSSProperties
                  }
                />
              );
            })}
          </span>
        )}
      </span>
      {celebrate && (
        <span className="repertoire-added" role="status">
          Added to repertoire list
        </span>
      )}
      {error && <span className="form-error">{error}</span>}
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
