import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { community } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { TempoSlider, sectionLabel, useTempo } from "../components/TempoSlider.tsx";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import type { ScoreMode } from "./useActiveScore.ts";

// Reuse the OMR notation renderer; lazy so OSMD stays out of the main bundle.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);

interface LibraryDetailProps {
  score: LibraryScore;
  onBack: () => void;
  onPractice: (score: LibraryScore, mode: ScoreMode) => void;
}

export function LibraryDetail({ score, onBack, onPractice }: LibraryDetailProps) {
  // Listen-preview tempo: seeded from the catalog's tempo when it has one,
  // otherwise adopted from the timeline the ListenButton fetches on first press.
  const tempo = useTempo();
  const [previewing, setPreviewing] = useState(false);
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
          ← Library
        </button>
        {score.license && <span className="hint">{score.license}</span>}
      </div>

      <h2 className="library-title">{score.title}</h2>
      {meta && <p className="hint">{meta}</p>}

      <SaveToRepertoire score={score} />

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

/** "Save to repertoire" — adds this library score to the signed-in player's
 *  repertoire list (which shows on their public profile and feeds the practice
 *  set picker). Signed out, it points the player to the Account tab to sign in. */
function SaveToRepertoire({ score }: { score: LibraryScore }) {
  const token = useCommunityAuth((s) => s.token);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  // Transient flag that drives the firework + "Added" flourish on a fresh save.
  const [celebrate, setCelebrate] = useState(false);

  // Clear the flourish a few seconds after it fires so it doesn't linger.
  useEffect(() => {
    if (!celebrate) return;
    const t = window.setTimeout(() => setCelebrate(false), 2600);
    return () => window.clearTimeout(t);
  }, [celebrate]);

  const save = async () => {
    if (!token || state === "saving" || state === "saved") return;
    setState("saving");
    setError(null);
    try {
      await community.addRepertoire(token, {
        source: score.source,
        ext_id: score.ext_id,
        title: score.title,
        composer: score.composer ?? null,
        instrument: score.instrument ?? null,
        kind: score.kind ?? null,
        musicxml_url: score.musicxml_url,
      });
      setState("saved");
      setCelebrate(true);
    } catch (e) {
      setState("error");
      setError((e as Error).message);
    }
  };

  if (!token) {
    return <p className="hint">Sign in (Account tab) to save this to your repertoire.</p>;
  }
  return (
    <div className="library-repertoire-save">
      <span className="repertoire-btn-wrap">
        <button
          className="tonal"
          onClick={save}
          disabled={state === "saving" || state === "saved"}
        >
          {state === "saved" ? "★ In your repertoire" : state === "saving" ? "Saving…" : "☆ Add to repertoire"}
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
