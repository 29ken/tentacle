import { useState } from "react";
import { DRILLS, drillById } from "../practice/drills.ts";
import { useLiveScore } from "./useLiveScore.ts";
import { drillToTimeline } from "./timeline.ts";
import { LivePlayView } from "./LivePlayView.tsx";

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
          <select
            value={live.a4}
            onChange={(e) => live.setA4(Number(e.target.value))}
            disabled={active}
          >
            {A4_OPTIONS.map((hz) => (
              <option key={hz} value={hz}>
                {hz} Hz
              </option>
            ))}
          </select>
        </label>
      }
      controls={
        <div className="row" style={{ marginTop: 12 }}>
          <select
            value={drillId}
            onChange={(e) => setDrillId(e.target.value)}
            disabled={active}
            className="drill-select"
            style={{ flex: 1 }}
          >
            {DRILLS.filter((d) => d.kind === "sequence").map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.bpm} bpm
              </option>
            ))}
          </select>
          <button
            className="primary"
            onClick={active ? live.stop : () => void live.start(drillToTimeline(drill))}
          >
            {active ? "Stop" : "Start"}
          </button>
        </div>
      }
      hint="A 4-beat count-in clicks you in, then play one scale note per beat. Notes color live as you play (green/yellow/red); the final score is your average intonation. All on-device."
    />
  );
}
