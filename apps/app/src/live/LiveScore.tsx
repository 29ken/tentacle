import { useState } from "react";
import { DRILLS, drillById } from "../practice/drills.ts";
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
  const [drillId, setDrillId] = useState(DRILLS[0].id);
  const live = useLiveScore();
  const drill = drillById(drillId)!;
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
            options={DRILLS.filter((d) => d.kind === "sequence").map((d) => ({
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
      hint="A 4-beat count-in clicks you in, then play one scale note per beat. Notes color live as you play (green/yellow/red); the final score is your average intonation. All on-device."
    />
  );
}
