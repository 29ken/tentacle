import type { NoteResult } from "../api/client.ts";
import { pitchColors } from "./annotate.ts";
import { heatGrade, measureHeat } from "./heatmap.ts";

/**
 * The whole take as one strip: a cell per printed measure, colored by average
 * intonation credit (colorblind-aware via pitchColors). Renders nothing for
 * short pieces or reports without per-note measure numbers.
 */
export function Heatmap({ notes }: { notes: NoteResult[] }) {
  const cells = measureHeat(notes);
  if (cells.length < 4) return null;
  const colors = pitchColors();
  return (
    <div style={{ margin: "8px 0" }}>
      <strong style={{ fontSize: "0.85rem" }}>Intonation map</strong>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 6 }}>
        {cells.map((c) => {
          const label =
            c.credit == null
              ? `Measure ${c.measure}: no graded notes`
              : `Measure ${c.measure}: ${c.credit} out of 100 across ${c.notes} note${c.notes === 1 ? "" : "s"}`;
          return (
            <span
              key={c.measure}
              role="img"
              title={label}
              aria-label={label}
              style={{
                width: 14,
                height: 14,
                borderRadius: 3,
                background: colors[heatGrade(c.credit)],
                opacity: c.credit == null ? 0.35 : 1,
              }}
            />
          );
        })}
      </div>
      <p className="hint" style={{ margin: "4px 0 0" }}>
        One cell per measure, first to last — where the piece slips, at a glance.
      </p>
    </div>
  );
}
