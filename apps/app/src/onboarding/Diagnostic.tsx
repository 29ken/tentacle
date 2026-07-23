/**
 * Cold-start diagnostic — a top "skill check" notification banner and the guided runner.
 *
 * The banner (DiagnosticBanner) mounts once at the app root (see main.tsx) so it drops
 * in on EVERY app open, on any tab or screen, until the diagnostic is complete. It
 * behaves like an iOS notification: swipe up to dismiss, or tap it to open the check
 * (intro listing the probes → the runner). The runner drives each probe through the
 * normal ScalePractice screen via its `preset` prop (see practice: ScalePreset). Each
 * take is graded on-device, tagged `metadata.diagnostic_probe`, and seeds the skill
 * model through the usual ingest; `onGraded` advances to the next probe. `dismissed` is
 * session-only, so a swipe-away nudge returns next launch until it's actually complete.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { shouldShowDiagnostic, useDiagnostic } from "../state/useDiagnostic.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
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

/** Pull-up distance (px) past which a swipe dismisses the banner; a touch that moves
 *  less than TAP_SLOP counts as a tap that opens the check instead. */
const DISMISS_PX = 44;
const TAP_SLOP = 8;

/**
 * The always-on skill-check notification. Mounted once at the app root (main.tsx) so
 * it shows on every launch while signed in and the diagnostic isn't done. Swipe up to
 * dismiss for the session; tap to open the guided runner.
 */
export function DiagnosticBanner() {
  const { info, dismissed, dismiss, refresh } = useDiagnostic();
  const username = useCommunityAuth((s) => s.user?.username ?? null);
  const [phase, setPhase] = useState<"idle" | "intro" | "run">("idle");
  const [pull, setPull] = useState(0); // px the banner has been dragged upward (>= 0)
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const startY = useRef<number | null>(null);
  const pullRef = useRef(0); // latest pull, read at touch-end (state may lag the last move)
  const moved = useRef(false);

  // Re-fetch whenever the signed-in user changes. The auth token restores
  // asynchronously at cold start (so at first paint we may look signed out), and the
  // user can sign in/out mid-session — refetch to match, or the banner never appears
  // on the first launch (or lingers with a stale check after sign-out).
  useEffect(() => {
    void refresh();
  }, [username, refresh]);

  const beginDismiss = useCallback(() => {
    setDismissing(true);
    window.setTimeout(() => dismiss(), 240); // let it slide up before it unmounts
  }, [dismiss]);

  if (phase === "run" && info) {
    return <DiagnosticRunner probes={info.probes} onClose={() => setPhase("idle")} />;
  }

  const show = phase === "idle" && !!info && shouldShowDiagnostic({ info, dismissed });

  const onTouchStart = (e: React.TouchEvent) => {
    startY.current = e.touches[0]?.clientY ?? null;
    moved.current = false;
    setDragging(true);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (startY.current == null) return;
    const dy = (e.touches[0]?.clientY ?? startY.current) - startY.current;
    if (Math.abs(dy) > TAP_SLOP) moved.current = true;
    const up = Math.max(0, -dy); // only follow an upward pull
    pullRef.current = up;
    setPull(up);
  };
  const onTouchEnd = () => {
    setDragging(false);
    startY.current = null;
    if (pullRef.current >= DISMISS_PX) beginDismiss();
    else setPull(0); // snap back
    pullRef.current = 0;
  };

  const open = () => {
    if (!moved.current) setPhase("intro");
  };

  const bannerStyle: CSSProperties = {
    transform: dismissing
      ? "translateX(-50%) translateY(-140%)"
      : pull
        ? `translateX(-50%) translateY(${-pull}px)`
        : undefined, // rest: CSS keeps it centered (translateX(-50%))
    opacity: dismissing ? 0 : pull ? Math.max(0.4, 1 - pull / 140) : undefined,
    transition: dragging ? "none" : "transform 240ms ease, opacity 240ms ease",
    touchAction: "none", // we own the vertical gesture; don't let the page scroll
  };

  return (
    <>
      {show && (
        <div
          className="diag-toast"
          style={bannerStyle}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <span className="diag-toast-grab" aria-hidden="true" />
          <div className="diag-toast-row">
            <button className="diag-toast-open" onClick={open}>
              <span className="diag-toast-icon" aria-hidden="true">
                🎯
              </span>
              <span className="diag-toast-text">
                <strong>Take a quick skill check</strong>
                <span>
                  ~3 min, so practice targets your real weak spots. Tap to start · swipe
                  up to hide.
                </span>
              </span>
            </button>
            <button
              className="diag-toast-x"
              aria-label="Dismiss"
              onClick={() => beginDismiss()}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {phase === "intro" && info && (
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
