/**
 * Cold-start diagnostic nudge — the "quick skill check" banner + a self-contained
 * intro that lists the probes to play. Kept self-contained (no App-router screen)
 * so wiring it in is one line. The banner mirrors SoundCheckBanner; the intro lists
 * the server's probe sequence (GET /student/diagnostic) so a new player can see
 * exactly what to play. Functional only — styling is deferred by policy.
 *
 * Running the probes reuses the existing Scales grading: "Open Scales" navigates
 * there. Auto-driving each probe scale + tagging the take as
 * `metadata.diagnostic_probe` is the next step (a small preset hook on ScalePractice).
 */
import { useEffect, useState, type CSSProperties } from "react";
import { shouldShowDiagnostic, useDiagnostic } from "../state/useDiagnostic.ts";

const veil: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.45)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  zIndex: 60,
};
const card: CSSProperties = { maxWidth: 460, width: "100%", maxHeight: "80vh", overflowY: "auto" };

export function DiagnosticNudge({ onOpenScales }: { onOpenScales: () => void }) {
  const { info, dismissed, load, dismiss } = useDiagnostic();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  if (!shouldShowDiagnostic({ info, dismissed }) || !info) return null;

  return (
    <>
      <div className="sc-banner">
        <div className="settings-row-text">
          <span className="settings-row-title">Take a quick skill check</span>
          <span className="settings-row-sub">
            ~3 minutes: play a scale and a double stop so your practice targets your real
            weak spots from day one.
          </span>
        </div>
        <div className="row" style={{ gap: 8, flex: "none" }}>
          <button className="text-btn" onClick={dismiss}>
            Later
          </button>
          <button className="primary" onClick={() => setOpen(true)}>
            Start
          </button>
        </div>
      </div>

      {open && (
        <div style={veil} onClick={() => setOpen(false)}>
          <div className="panel" style={card} onClick={(e) => e.stopPropagation()}>
            <h2>Skill check — {info.probes.length} short takes</h2>
            <p className="hint">
              Play each of these in the Scales tab. We grade them and seed your skill map, so
              your first recommendations aren&apos;t guesses. It only measures what a mic can
              hear — bowing, shifting and tone come later.
            </p>
            <ol style={{ paddingLeft: 20, margin: "12px 0" }}>
              {info.probes.map((p) => (
                <li key={p.id} style={{ marginBottom: 10 }}>
                  <strong>{p.title}</strong>
                  <div className="hint">{p.instructions}</div>
                </li>
              ))}
            </ol>
            <div className="row" style={{ gap: 8 }}>
              <button className="text-btn" onClick={() => setOpen(false)}>
                Close
              </button>
              <button
                className="primary"
                onClick={() => {
                  setOpen(false);
                  onOpenScales();
                }}
              >
                Open Scales
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
