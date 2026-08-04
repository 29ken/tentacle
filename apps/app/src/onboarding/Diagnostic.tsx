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
 *
 * The check RESUMES: closing it half-way (or force-quitting the app) picks up at the
 * first probe you haven't recorded rather than replaying probe 1, because the cursor
 * comes from which probes are done (see state/useDiagnostic: server's
 * `completed_probe_ids` ∪ this session's) and not from where the runner happened to
 * start. Opening a check that's already finished is a deliberate re-take, so that one
 * case starts from the top.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  advanceProbeIndex,
  completedProbeIds,
  coreProbes,
  nextProbeIndex,
  shouldShowDiagnostic,
  useDiagnostic,
} from "../state/useDiagnostic.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import type { DiagnosticProbe } from "../api/student.ts";
import { ScalePractice, type ScalePreset } from "../scales/ScalePractice.tsx";
import { BowCheck, type BowPreset } from "../practice/BowCheck.tsx";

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

/**
 * Map a server probe (client-vocabulary params) to a ScalePractice preset.
 *
 * `root` / `start_octave` are normally ABSENT from the spec and stay undefined
 * here on purpose — ScalePractice then falls back to the player's own instrument
 * register, so a cellist gets a cello-register drill rather than the violin key
 * the probes used to hardcode. They're still mapped so a future probe can pin a
 * key deliberately.
 */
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
    shiftPattern: p.shift_pattern as ScalePreset["shiftPattern"],
    pedalMidi: p.pedal_midi as number | undefined,
    beats: p.beats as number | undefined,
    tag: probe.id,
    onGraded,
  };
}

/** Same, for the open-string bow probe (rendered by the warm-up, not a score). */
function bowPresetFor(probe: DiagnosticProbe, onGraded: () => void): BowPreset {
  const p = (probe.params ?? {}) as Record<string, unknown>;
  return {
    bpm: p.bpm as number | undefined,
    beatsPerBow: p.beats_per_bow as number | undefined,
    tag: probe.id,
    onGraded,
  };
}

/** Sequences the probes: renders ScalePractice preset to the current probe; when a
 *  take is graded (`onGraded`) it advances past every probe still outstanding, and
 *  finishes after the last one. Starts at the first unrecorded probe, so a check
 *  closed half-way resumes instead of restarting. */
export function DiagnosticRunner({
  probes,
  onClose,
}: {
  probes: DiagnosticProbe[];
  onClose: () => void;
}) {
  const { info, localDone, markComplete, markProbeDone, refresh } = useDiagnostic();

  // Where to pick up, decided once at mount. Opening a check that's already
  // finished means "re-take" (Settings offers exactly that), so it starts at the
  // top with nothing to skip; otherwise we resume at the first outstanding probe
  // and step over any later one that's already recorded.
  const [plan] = useState(() => {
    const done = completedProbeIds({ info, localDone });
    const retake = probes.length > 0 && probes.every((p) => done.has(p.id));
    return { start: retake ? 0 : nextProbeIndex(probes, done), skip: retake ? new Set<string>() : done };
  });
  const [i, setI] = useState(plan.start);
  const skipRef = useRef(plan.skip);
  const iRef = useRef(i);
  iRef.current = i;

  const advance = useCallback(() => {
    const current = probes[iRef.current];
    if (current) {
      skipRef.current.add(current.id);
      markProbeDone(current.id); // so closing now still resumes past this probe
    }
    void refresh();
    const next = advanceProbeIndex(probes, skipRef.current, iRef.current);
    iRef.current = next;
    setI(next);
  }, [probes, markProbeDone, refresh]);

  // Finishing closes the runner — from an effect, not mid-render, and once only
  // (both call sites pass a fresh `onClose` identity every render).
  const finished = useRef(false);
  useEffect(() => {
    if (i < probes.length || finished.current) return;
    finished.current = true;
    if (probes.length > 0) markComplete();
    void refresh();
    onClose();
  }, [i, probes.length, markComplete, refresh, onClose]);

  const probe = probes[i];
  if (!probe) return null;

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
      {/* Remount per probe (key) so the renderer re-initialises from the new preset.
          The bow probe has no score to read — it's the open-string warm-up, whose
          own grader is what measures the right hand. */}
      {probe.kind === "bow" ? (
        <BowCheck key={probe.id} preset={bowPresetFor(probe, advance)} />
      ) : (
        <ScalePractice key={probe.id} preset={presetFor(probe, advance)} />
      )}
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
  const { info, dismissed, localDone, clearLocalDone, dismiss, refresh } = useDiagnostic();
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
  // on the first launch (or lingers with a stale check after sign-out). This
  // session's probe progress belongs to whoever was signed in, so it goes too.
  useEffect(() => {
    clearLocalDone();
    void refresh();
  }, [username, refresh, clearLocalDone]);

  const beginDismiss = useCallback(() => {
    setDismissing(true);
    window.setTimeout(() => dismiss(), 240); // let it slide up before it unmounts
  }, [dismiss]);

  // The nudge runs the CORE sequence only — the extended drills are opt-in and
  // reachable from Settings, which runs the full list (see coreProbes).
  const probes = coreProbes(info);

  if (phase === "run" && info) {
    return <DiagnosticRunner probes={probes} onClose={() => setPhase("idle")} />;
  }

  const show = phase === "idle" && !!info && shouldShowDiagnostic({ info, dismissed, localDone });

  // Progress, for the intro: which probes are already recorded and how many are left.
  const done = completedProbeIds({ info, localDone });
  const left = probes.filter((p) => !done.has(p.id)).length;
  const resuming = left > 0 && left < probes.length;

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
            <h2>
              {resuming
                ? `Skill check — ${left} take${left === 1 ? "" : "s"} left`
                : `Skill check — ${probes.length} short takes`}
            </h2>
            <p className="hint">
              One take each for your left hand, your timing and your bow. We grade them and
              seed your skill map, so your first recommendations aren&apos;t guesses. It only
              measures what a mic can hear — tone and vibrato still need a teacher&apos;s ear.
            </p>
            <ol style={{ paddingLeft: 20, margin: "12px 0" }}>
              {probes.map((p) => (
                <li key={p.id} style={{ marginBottom: 10, opacity: done.has(p.id) ? 0.55 : 1 }}>
                  <strong>
                    {done.has(p.id) && "✓ "}
                    {p.title}
                  </strong>
                  <div className="hint">{done.has(p.id) ? "Recorded" : p.instructions}</div>
                </li>
              ))}
            </ol>
            <div className="row" style={{ gap: 8 }}>
              <button className="text-btn" onClick={() => setPhase("idle")}>
                Not now
              </button>
              <button className="primary" onClick={() => setPhase("run")}>
                {resuming ? "Resume skill check" : "Begin skill check"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
