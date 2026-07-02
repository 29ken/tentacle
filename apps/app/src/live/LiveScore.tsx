import { useEffect, useMemo, useState } from "react";
import { drillById, drillsForInstrument } from "../practice/drills.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { useLiveScore } from "./useLiveScore.ts";
import { drillToTimeline } from "./timeline.ts";
import { LivePlayView } from "./LivePlayView.tsx";
import { Select } from "../ui/Select.tsx";

const A4_OPTIONS = [440, 441, 442, 443];

/**
 * Play tab — live, on-device scoring against a scale drill (count-in metronome,
 * one note per beat). Real pieces are played live from the Score / Library tabs;
 * this is the exercise surface. Both share `useLiveScore` + `LivePlayView`.
 */
export function LiveScore() {
  // Drills follow the player's instrument (open-string scales in its register).
  const instrumentId = useInstrument((s) => s.id);
  const drills = useMemo(
    () => drillsForInstrument(instrumentId).filter((d) => d.kind === "sequence"),
    [instrumentId],
  );
  const [drillId, setDrillId] = useState(drills[0].id);
  // Switching instrument changes the list — keep the selection valid.
  useEffect(() => {
    if (!drills.some((d) => d.id === drillId)) setDrillId(drills[0].id);
  }, [drills, drillId]);
  const live = useLiveScore();
  const drill = drillById(drillId) ?? drills[0];
  const active = live.phase === "countin" || live.phase === "playing";

  return (
    <LivePlayView
      live={live}
      title="Play & score (live)"
      headerRight={
        <label className="a-ref">
          A4
          <Select
            value={live.a4}
            onChange={(v) => live.setA4(Number(v))}
            disabled={active}
            options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
          />
        </label>
      }
      controls={
        <div className="row" style={{ marginTop: 12 }}>
          <Select
            value={drillId}
            onChange={setDrillId}
            disabled={active}
            className="drill-select"
            style={{ flex: 1 }}
            aria-label="Drill"
            options={drills.map((d) => ({
              value: d.id,
              label: `${d.name} · ${d.bpm} bpm`,
            }))}
          />
          {active ? (
            <>
              {/* Reset abandons the take; Stop & analyze scores just the notes
                  played so far (only once notes are sounding). */}
              <button className="tonal" onClick={live.stop}>
                Reset
              </button>
              {live.phase === "playing" && (
                <button className="primary" onClick={live.finishHere}>
                  Stop &amp; analyze
                </button>
              )}
            </>
          ) : (
            <button className="primary" onClick={() => void live.start(drillToTimeline(drill))}>
              Start
            </button>
          )}
        </div>
      }
      hint="A 4-beat count-in clicks you in, then play one scale note per beat. Notes color live as you play (green/yellow/red); the final score is your average intonation. A right note played off the beat is flagged late/early, not out of tune. All on-device."
    />
  );
}
