/**
 * Cold-start diagnostic — the "quick skill check" nudge and the guided runner.
 *
 * Flow: a dismissible banner (mirrors SoundCheckBanner) → an intro listing the
 * probes → the runner, which drives each probe through the normal ScalePractice
 * screen via its `preset` prop (see practice: ScalePreset). Each probe take is
 * graded on-device, tagged `metadata.diagnostic_probe`, and seeds the skill model
 * through the usual ingest; `onGraded` advances to the next probe. Functional only —
 * styling deferred by policy. `dismissed` is session-only so the nudge persists
 * until the diagnostic is actually complete.
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { shouldShowDiagnostic, useDiagnostic } from "../state/useDiagnostic.ts";
import type { DiagnosticProbe } from "../api/student.ts";
import { ScalePractice, type ScalePreset } from "../scales/ScalePractice.tsx";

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
const runnerWrap: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "var(--md-sys-color-background, #101418)",
  zIndex: 70,
  overflowY: "auto",
  padding: "12px 12px 40px",
};

/** Map a server probe (client-vocabulary params) to a ScalePractice preset. */
function presetFor(probe: DiagnosticProbe, onGraded: () => void): ScalePreset {
  const p = (probe.params ?? {}) as Record<string, unknown>;
  return {
    family: p.family as ScalePreset["family"],
    rootName: p.root as string | undefined,
    typeId: p.scale_type as string | undefined,
    interval: p.interval as ScalePreset["interval"],
    startOctave: p.start_octave as number | undefined,
    octaves: p.octaves as number | undefined,
    direction: p.direction as ScalePreset["direction"],
    bpm: p.bpm as number | undefined,
    tag: probe.id,
    onGraded,
  };
}

/** Sequences the probes: renders ScalePractice preset to the current probe; when a
 *  take is graded (`onGraded`) it advances, and finishes after the last one. */
export function DiagnosticRunner({
  probes,
  onClose,
}: {
  probes: DiagnosticProbe[];
  onClose: () => void;
}) {
  const { markComplete, refresh } = useDiagnostic();
  const [i, setI] = useState(0);

  const advance = useCallback(() => {
    setI((prev) => {
      const next = prev + 1;
      if (next >= probes.length) {
        markComplete();
        void refresh();
        onClose();
        return prev;
      }
      return next;
    });
  }, [probes.length, markComplete, refresh, onClose]);

  const probe = probes[i];
  if (!probe) {
    onClose();
    return null;
  }

  return (
    <div style={runnerWrap}>
      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className="hint">
            Skill check · {i + 1} of {probes.length}
          </span>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <h2 style={{ margin: "4px 0" }}>{probe.title}</h2>
        <p className="hint">
          {probe.instructions} Record it below — we grade it automatically and move on.
        </p>
      </div>
      {/* Remount per probe (key) so ScalePractice re-initialises from the new preset. */}
      <ScalePractice key={probe.id} preset={presetFor(probe, advance)} />
    </div>
  );
}

export function DiagnosticNudge() {
  const { info, dismissed, load, dismiss } = useDiagnostic();
  const [phase, setPhase] = useState<"idle" | "intro" | "run">("idle");

  useEffect(() => {
    void load();
  }, [load]);

  if (phase === "run" && info) {
    return <DiagnosticRunner probes={info.probes} onClose={() => setPhase("idle")} />;
  }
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
          <button className="primary" onClick={() => setPhase("intro")}>
            Start
          </button>
        </div>
      </div>

      {phase === "intro" && (
        <div style={veil} onClick={() => setPhase("idle")}>
          <div className="panel" style={card} onClick={(e) => e.stopPropagation()}>
            <h2>Skill check — {info.probes.length} short takes</h2>
            <p className="hint">
              We grade each take and seed your skill map, so your first recommendations
              aren&apos;t guesses. It only measures what a mic can hear — bowing, shifting and
              tone come later.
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
              <button className="text-btn" onClick={() => setPhase("idle")}>
                Not now
              </button>
              <button className="primary" onClick={() => setPhase("run")}>
                Begin skill check
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
