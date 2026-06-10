import { useState } from "react";
import { DRILLS, drillById } from "./drills.ts";
import { usePracticeSession } from "./usePracticeSession.ts";

const A4_OPTIONS = [440, 441, 442, 443];

function gradeClass(g: string): string {
  return g === "green" ? "in-tune" : g === "yellow" ? "near-tune" : g === "red" ? "off-tune" : "";
}

export function Practice() {
  const [drillId, setDrillId] = useState(DRILLS[0].id);
  const session = usePracticeSession();
  const drill = drillById(drillId)!;
  const running = session.phase === "running";

  const cents = session.liveCents ?? 0;
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));
  const tuneClass = session.liveGrade ? gradeClass(session.liveGrade) : "";

  return (
    <div className="panel">
      <div className="row">
        <strong>Practice</strong>
        <label className="a-ref">
          A4
          <select
            value={session.a4}
            onChange={(e) => session.setA4(Number(e.target.value))}
            disabled={running}
          >
            {A4_OPTIONS.map((hz) => (
              <option key={hz} value={hz}>
                {hz} Hz
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <select
          value={drillId}
          onChange={(e) => setDrillId(e.target.value)}
          disabled={running}
          style={{ flex: 1 }}
          className="drill-select"
        >
          {DRILLS.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <button
          className="primary"
          onClick={running ? session.stop : () => void session.start(drill)}
        >
          {running ? "Stop" : "Start"}
        </button>
      </div>
      <p className="hint">{drill.description}</p>

      {session.phase !== "done" && (
        <>
          <div className={`tuner-note ${tuneClass}`}>
            <span className="tuner-name">
              {session.currentNote ?? drill.notes[0]}
            </span>
            <span className="tuner-cents mono">
              {running && session.liveCents !== null
                ? `${cents > 0 ? "+" : ""}${cents.toFixed(0)}¢`
                : running
                  ? "listening…"
                  : "press Start"}
            </span>
          </div>

          <div className="needle">
            <div className="needle-center" />
            {running && session.liveCents !== null && (
              <div className={`needle-mark ${tuneClass}`} style={{ left: `${needlePct}%` }} />
            )}
          </div>

          <div className="meter" style={{ marginTop: 12 }}>
            <span style={{ width: `${Math.round(session.holdProgress * 100)}%` }} />
          </div>
          <div className="row">
            <span className="hint">
              {drill.kind === "sustain"
                ? "Hold dead-center (green) to fill the bar"
                : `Note ${Math.min(session.index + 1, session.total)} / ${session.total} — hold in tune to advance`}
            </span>
          </div>
        </>
      )}

      {session.phase === "done" && (
        <div className="score-summary" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <strong style={{ marginBottom: 8 }}>
            Done — {session.outcomes.filter((o) => o.grade === "green").length}/
            {session.outcomes.length} dead-on
          </strong>
          <ul className="note-list">
            {session.outcomes.map((o, i) => (
              <li key={i} className={`note-row grade-${o.grade}`}>
                <span className="note-name">{o.note}</span>
                <span className="mono">
                  {o.bestCents === null
                    ? "missed"
                    : `best ${o.bestCents > 0 ? "+" : ""}${o.bestCents}¢`}
                </span>
                <span className={`grade-tag grade-${o.grade}`}>{o.grade}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {session.error && <p className="status-bad mono">{session.error}</p>}
    </div>
  );
}
