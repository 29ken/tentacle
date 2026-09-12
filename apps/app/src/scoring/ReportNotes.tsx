import type { NoteResult } from "../api/client.ts";

function centsLabel(detected_hz: number | null, cents_off: number | null): string {
  if (detected_hz === null) return "not detected";
  return `${cents_off! > 0 ? "+" : ""}${cents_off}¢ (${detected_hz} Hz)`;
}

/**
 * The per-note results list shared by the Score and Scales tabs. A double stop /
 * chord shows each of its pitches graded individually beneath the row.
 */
export function ReportNotes({ notes }: { notes: NoteResult[] }) {
  return (
    <ul className="note-list">
      {notes
        .filter((n) => n.pitch_name !== "rest")
        .map((n) => (
          <li key={n.index} className={`note-row grade-${n.grade}`}>
            <span className="note-name">{n.pitch_name}</span>
            {n.chord_notes && n.chord_notes.length > 0 ? (
              <span className="chord-breakdown">
                {n.chord_notes.map((p, i) => (
                  <span key={i} className={`chord-pitch grade-${p.grade}`}>
                    {p.pitch_name}{" "}
                    {p.assumed
                      ? "with the lower note"
                      : p.detected_hz !== null
                        ? `${p.cents_off! > 0 ? "+" : ""}${p.cents_off}¢`
                        : p.played_name
                          ? `played ${p.played_name}?`
                          : "—"}
                  </span>
                ))}
              </span>
            ) : (
              <span className="mono">{centsLabel(n.detected_hz, n.cents_off)}</span>
            )}
            {n.expressive_role && (
              <span className="expressive-tag" title="Sharpness allowed (expressive)">
                {n.expressive_role}
              </span>
            )}
            <span className={`grade-tag grade-${n.grade}`}>{n.grade}</span>
          </li>
        ))}
    </ul>
  );
}
