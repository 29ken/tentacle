import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { TempoSlider, sectionLabel, useTempo } from "../components/TempoSlider.tsx";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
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
  // Listen-preview tempo: seeded from the catalog's tempo when it has one,
  // otherwise adopted from the timeline the ListenButton fetches on first press.
  const tempo = useTempo();
  const [previewing, setPreviewing] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // Playback line on the notation + tap/drag-to-seek (starts the preview there).
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);
  useEffect(() => tempo.reset(score.tempo_bpm), [score.uid, score.tempo_bpm, tempo.reset]); // eslint-disable-line react-hooks/exhaustive-deps

  const isExternal = score.kind === "external";
  const url = isExternal ? score.external_url ?? "#" : api.libraryMusicXmlUrl(score);
  const meta = [
    score.composer,
    score.instrument,
    score.is_solo ? "Solo" : null,
    score.genre,
    score.n_notes ? `${score.n_notes} notes` : null,
    score.source,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="panel">
      <div className="row">
        <button className="text-btn" onClick={onBack}>
          {backLabel}
        </button>
        {score.license && <span className="hint">{score.license}</span>}
      </div>

      <h2 className="library-title">{score.title}</h2>
      {meta && <p className="hint">{meta}</p>}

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
            <button className="text-btn" onClick={() => setFullscreen(true)}>
              ⛶ Full screen
            </button>
          </div>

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
              onSeekBeat={(b) => listenRef.current?.playFrom(b)}
            />
          </Suspense>

          {fullscreen && (
            <Suspense fallback={null}>
              <FullscreenScore
                musicXmlUrl={url}
                onClose={() => setFullscreen(false)}
                bar={
                  <>
                    <button className="primary" onClick={() => onPractice(score, "live")}>
                      ▶ Play along
                    </button>
                    <ListenButton
                      target={{ source: score.source, id: score.ext_id }}
                      title={score.title}
                      tempoMap={tempo.tempoMap ?? undefined}
                      label="Listen"
                    />
                    <a
                      className="text-btn"
                      style={{ color: "#fff" }}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      download
                    >
                      Download
                    </a>
                    <button className="tonal" onClick={() => onPractice(score, "upload")}>
                      Score
                    </button>
                    <button className="tonal" onClick={() => onPractice(score, "upload")}>
                      Record
                    </button>
                  </>
                }
              />
            </Suspense>
          )}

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
          <div className="library-actions">
            <button className="primary library-play" onClick={() => onPractice(score, "live")}>
              Play along live
            </button>
            <div className="library-actions-secondary">
              <ListenButton
                ref={listenRef}
                target={{ source: score.source, id: score.ext_id }}
                title={score.title}
                tempoMap={tempo.tempoMap ?? undefined}
                onTimeline={tempo.adopt}
                onBeat={setListenBeat}
                onPlayingChange={setPreviewing}
              />
              <button className="tonal" onClick={() => onPractice(score, "upload")}>
                Score a recording
              </button>
              <a className="text-btn" href={url} target="_blank" rel="noreferrer" download>
                Download
              </a>
            </div>
          </div>
        </>
      )}
    </div>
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
