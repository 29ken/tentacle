/**
 * Cold-start diagnostic — a top "skill check" notification banner and the guided runner.
 *
 * The banner (DiagnosticBanner) mounts once at the app root (see main.tsx) so it drops
 * in on EVERY app open, on any tab or screen, until the diagnostic is complete. It
 * behaves like an iOS notification: swipe up to dismiss, or tap it to open the check
 * (intro listing the probes → the runner). The runner drives each probe through the
 * normal ScalePractice screen — or, for the bow probe, BowCheck — via its `preset`
 * prop. Each take is graded on-device, tagged `metadata.diagnostic_probe`, and seeds
 * the skill model through the usual ingest. `dismissed` is session-only, so a
 * swipe-away nudge returns next launch until it's actually complete.
 *
 * A graded take is HELD, not sent. `holdTake` gives the runner the `commit`, and the take
 * only reaches the student model once the player keeps it — up to MAX_ATTEMPTS goes, then
 * the last is kept automatically. Retried attempts are DISCARDED rather than averaged:
 * a fumble would otherwise seed a wrong estimate that later takes only half-correct
 * (alpha ~0.5 on the second observation), while still raising the model's confidence in
 * a blend matching no performance actually given. On the very first take there is no
 * prior at all, so it lands as the level verbatim — which is what makes holding it worth
 * the plumbing.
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
import { useTf } from "../i18n.ts";
import { TargetIcon } from "../ui/icons.tsx";
import { fetchStudentModel, type DiagnosticProbe } from "../api/student.ts";
import { loadSkillLevel, useSkillLevel } from "../state/useSkillLevel.ts";
import { ScalePractice, type ScalePreset } from "../scales/ScalePractice.tsx";
import { useFoundation } from "../practice/useFoundation.ts";
import { BowCheck, type BowPreset } from "../practice/BowCheck.tsx";
import {
  beginToastSwipe,
  endToastSwipe,
  moveToastSwipe,
  type ToastSwipeState,
} from "./toastSwipe.ts";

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
// The runner covers the whole app, so it paints the app's own ground (`--md-surface`
// is what `body` uses) and its own ink. Real `--md-*` names, no hex fallback: this
// used to read `--md-sys-color-background`, a name the app never defines, so the
// near-black fallback painted the check in every appearance — a dark slab under
// light-theme panels and ink, whatever Appearance was set to. A skin or theme swap
// now reaches it the same way it reaches every other screen.
const runnerWrap: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "var(--md-surface)",
  color: "var(--md-on-surface)",
  zIndex: 70,
  overflowY: "auto",
  padding: "12px 12px 40px",
};
// Pinned to the bottom: a graded take leaves the player scrolled down at the
// report, so a keep/retry bar at the top of the scroller would be missed.
const endorseBar: CSSProperties = {
  position: "fixed",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 71,
  padding: "12px 16px calc(12px + env(safe-area-inset-bottom, 0px))",
  background: "var(--md-surface-container-high)",
  color: "var(--md-on-surface)",
  borderTop: "1px solid var(--md-outline-variant)",
};

/**
 * How many goes at one probe before the last take is kept automatically.
 *
 * Retrying exists to rescue a fumble, not to hunt a ceiling. Uncapped it becomes
 * best-of-N, which reads high — and over-estimating is the expensive direction:
 * it recommends material the player flounders on, where under-estimating just
 * means easy material the model corrects within a few real sessions.
 */
const MAX_ATTEMPTS = 3;

/**
 * Map a server probe (client-vocabulary params) to a ScalePractice preset.
 *
 * `root` / `start_octave` are normally ABSENT from the spec and stay undefined
 * here on purpose — ScalePractice then falls back to the player's own instrument
 * register, so a cellist gets a cello-register drill rather than the violin key
 * the probes used to hardcode. They're still mapped so a future probe can pin a
 * key deliberately.
 */
function presetFor(
  probe: DiagnosticProbe,
  attempt: number,
  holdTake: (commit: () => void) => void,
): ScalePreset {
  const p = (probe.params ?? {}) as Record<string, unknown>;
  return {
    attempt,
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
    holdTake,
  };
}

/** Same, for the open-string bow probe (rendered by the warm-up, not a score). */
function bowPresetFor(
  probe: DiagnosticProbe,
  attempt: number,
  holdTake: (commit: () => void) => void,
): BowPreset {
  const p = (probe.params ?? {}) as Record<string, unknown>;
  return {
    bpm: p.bpm as number | undefined,
    beatsPerBow: p.beats_per_bow as number | undefined,
    tag: probe.id,
    attempt,
    holdTake,
  };
}

/** Sequences the probes: renders ScalePractice preset to the current probe; when a
 *  take is kept (`holdTake` → "Use this take") it advances past every probe still outstanding, and
 *  finishes after the last one. Starts at the first unrecorded probe, so a check
 *  closed half-way resumes instead of restarting. */
export function DiagnosticRunner({
  probes,
  onClose,
  onFinished,
}: {
  probes: DiagnosticProbe[];
  onClose: () => void;
  /** Called instead of `onClose` when every probe is done — a completed check
   *  and a mid-way Close are different exits (only one may earn a follow-up). */
  onFinished?: () => void;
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

  // A graded take waits here until the player keeps it. Holding the `commit`
  // rather than sending on grade is the whole point: a retried attempt is simply
  // never committed, so it can't move the estimate. That matters most on the very
  // first take, which DEFINES the level outright (no prior to smooth against);
  // after that a second take of the same probe would average in at ~50% and, worse,
  // still raise `confidence` in a blend that matches no performance actually given.
  const [attempt, setAttempt] = useState(1);
  const [pending, setPending] = useState<(() => void) | null>(null);

  const holdTake = useCallback((commit: () => void) => {
    setPending(() => commit); // stored, not called — see above
  }, []);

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

  /** Send the held take and move on. */
  const keep = useCallback(() => {
    pending?.();
    setPending(null);
    setAttempt(1);
    advance();
  }, [pending, advance]);

  /** Discard the held take and play the probe again — it never reaches the model.
   *  A re-take weeks later is different: that goes through the normal ingest as a
   *  genuine second observation, because by then the player really has changed. */
  const retry = useCallback(() => {
    setPending(null);
    setAttempt((a) => a + 1);
  }, []);

  // Finishing closes the runner — from an effect, not mid-render, and once only
  // (both call sites pass a fresh `onClose` identity every render).
  const finished = useRef(false);
  useEffect(() => {
    if (i < probes.length || finished.current) return;
    finished.current = true;
    if (probes.length > 0) markComplete();
    void refresh();
    (onFinished ?? onClose)();
  }, [i, probes.length, markComplete, refresh, onClose, onFinished]);

  const probe = probes[i];
  if (!probe) return null;

  const lastGo = attempt >= MAX_ATTEMPTS;

  return (
    // Extra bottom room while the keep/retry bar is up, so it can't cover the report
    // the player is deciding on.
    <div style={pending ? { ...runnerWrap, paddingBottom: 160 } : runnerWrap}>
      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className="hint">
            Skill check · {i + 1} of {probes.length}
            {attempt > 1 && ` · go ${attempt} of ${MAX_ATTEMPTS}`}
          </span>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <h2 style={{ margin: "4px 0" }}>{probe.title}</h2>
        <p className="hint">
          {probe.instructions} Record it below — you can play it again if you&apos;re not
          happy with the take.
        </p>
      </div>
      {/* Remount per probe AND per attempt (key) so a retry starts the renderer clean.
          The bow probe has no score to read — it's the open-string warm-up, whose
          own grader is what measures the right hand. */}
      {probe.kind === "bow" ? (
        <BowCheck
          key={`${probe.id}:${attempt}`}
          preset={bowPresetFor(probe, attempt, holdTake)}
        />
      ) : (
        <ScalePractice
          key={`${probe.id}:${attempt}`}
          preset={presetFor(probe, attempt, holdTake)}
        />
      )}

      {pending && (
        <div style={endorseBar}>
          <p className="hint" style={{ margin: "0 0 8px" }}>
            {lastGo
              ? "Last go — we'll use this take."
              : "Only the take you keep counts towards your skill map."}
          </p>
          <div className="row" style={{ gap: 8 }}>
            {!lastGo && (
              <button className="text-btn" onClick={retry}>
                Play it again
              </button>
            )}
            <button className="primary" onClick={keep}>
              Use this take
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Model average (0-100) below which the completed check offers Beginner grading.
 *  Conservative on purpose: only a clearly-low read earns the offer — the default
 *  Standard bands are right for everyone in the middle, and proposing "advanced"
 *  off one diagnostic would overreach the other way. */
const OFFER_BEGINNER_BELOW = 40;

/**
 * After a completed skill check: if the model read clearly low and the player has
 * never chosen a grading strictness, offer Beginner ONCE. This is the wire between
 * the check and the setting — without it a brand-new player is graded at Standard
 * (±15/35¢), sees red on most notes, and reads it as "I'm bad at the violin" when
 * the app had already measured exactly how new they are.
 *
 * Best-effort by design: the last take folds into the model on the server's own
 * time, so we wait a beat, read whatever it has, and on any doubt (no model,
 * offline, mid read) show nothing at all rather than a wrong proposal.
 */
function StrictnessProposal({ onDone }: { onDone: () => void }) {
  const setLevel = useSkillLevel((s) => s.setLevel);
  const [offer, setOffer] = useState(false);

  useEffect(() => {
    if (loadSkillLevel() != null) {
      onDone();
      return;
    }
    let cancelled = false;
    void (async () => {
      await new Promise((r) => setTimeout(r, 1500)); // let the last ingest land
      const model = await fetchStudentModel();
      if (cancelled) return;
      const levels = Object.values(model?.technical.skills ?? {})
        .map((s) => s.level)
        .filter((x): x is number => x != null);
      const avg = levels.length ? levels.reduce((a, b) => a + b, 0) / levels.length : null;
      if (avg != null && avg < OFFER_BEGINNER_BELOW) setOffer(true);
      else onDone();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!offer) return null;
  return (
    <div style={veil}>
      <div className="panel" style={card}>
        <h2>Friendlier grading while you learn?</h2>
        <p className="hint">
          Your skill check says you&apos;re just getting started. Beginner grading counts a
          note as in tune a little more easily, so the colours show you what to fix instead
          of going red at everything. You can change this any time in Settings → Grading
          strictness.
        </p>
        <div className="row" style={{ gap: 8 }}>
          <button className="text-btn" onClick={onDone}>
            Not now
          </button>
          <button
            className="primary"
            onClick={() => {
              setLevel("beginner");
              onDone();
            }}
          >
            Use beginner grading
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The always-on skill-check notification. Mounted once at the app root (main.tsx) so
 * it shows on every launch while signed in and the diagnostic isn't done. Swipe up to
 * dismiss for the session; tap to open the guided runner.
 */
export function DiagnosticBanner() {
  const tf = useTf();
  const { info, dismissed, localDone, clearLocalDone, dismiss, refresh } = useDiagnostic();
  const username = useCommunityAuth((s) => s.user?.username ?? null);
  const [phase, setPhase] = useState<"idle" | "intro" | "run" | "propose">("idle");
  const [pull, setPull] = useState(0); // px the banner has been dragged upward (>= 0)
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  // Latches on the first touch and never clears: see the drop-in note in bannerStyle.
  const [grabbed, setGrabbed] = useState(false);
  const swipe = useRef<ToastSwipeState | null>(null); // live gesture; state may lag the last move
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

  // Read BEFORE the phase branches below, not after. A hook after an early return
  // is a hook React counts on one render and not the next: tapping "Begin skill
  // check" moved this component to phase 'run', the run branch returned before this
  // line, and React threw "Rendered fewer hooks than expected" — which the root
  // ErrorBoundary turns into the whole app being replaced by the crash screen. The
  // banner's primary call to action took the app down every time; only the Settings
  // launch path (which mounts the runner directly) escaped it, which is why manual
  // testing kept missing it.
  //
  // Silent while they're on the foundation ladder: they've already told us they
  // are brand new, and the check's first probe is the very scale they can't
  // play yet. It returns of its own accord once the ladder is finished.
  const onLadder = useFoundation((s) => s.active);

  if (phase === "run" && info) {
    return (
      <DiagnosticRunner
        probes={probes}
        onClose={() => setPhase("idle")}
        // A finished check may earn one follow-up: the Beginner-grading offer
        // (only when no strictness was ever chosen — see StrictnessProposal).
        onFinished={() => setPhase(loadSkillLevel() == null ? "propose" : "idle")}
      />
    );
  }

  if (phase === "propose") {
    return <StrictnessProposal onDone={() => setPhase("idle")} />;
  }

  const show =
    phase === "idle" && !onLadder && !!info && shouldShowDiagnostic({ info, dismissed, localDone });

  // Progress, for the intro: which probes are already recorded and how many are left.
  const done = completedProbeIds({ info, localDone });
  const left = probes.filter((p) => !done.has(p.id)).length;
  const resuming = left > 0 && left < probes.length;

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return; // a second finger doesn't restart the drag
    const y = e.touches[0]?.clientY;
    if (y == null) return;
    swipe.current = beginToastSwipe(y, performance.now());
    moved.current = false;
    setDragging(true);
    setGrabbed(true);
    setPull(0);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = swipe.current;
    const y = e.touches[0]?.clientY;
    if (!s || y == null) return;
    const next = moveToastSwipe(s, y, performance.now());
    swipe.current = next;
    moved.current = next.moved;
    setPull(next.pull);
  };
  /**
   * Both ends of the gesture land here. On a banner pinned to the top of the
   * screen a `touchcancel` is NOT a gesture to throw away: the swipe runs out
   * of glass and the finger crosses the top edge, and a touch that leaves the
   * view — or that the system takes over — comes back as a cancel rather than
   * a lift. With only `onTouchEnd` wired, that left the banner hanging
   * mid-pull and un-dismissed, with `dragging` stuck on. That is exactly the
   * swipe that "didn't take" and had to be made two or three times.
   */
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = swipe.current;
    swipe.current = null;
    setDragging(false);
    if (!s) return;
    // Fold in where the finger actually left, which the last touchmove may
    // never have reported — a fast flick outruns the move samples.
    const y = e.changedTouches[0]?.clientY;
    const final = y == null ? s : moveToastSwipe(s, y, performance.now());
    moved.current = final.moved;
    if (endToastSwipe(final) === "dismiss") beginDismiss();
    else setPull(0); // snap back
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
    // The drop-in keyframes animate `transform` too, and a RUNNING ANIMATION
    // OUTRANKS AN INLINE STYLE — so for the banner's first 420ms a drag moved
    // nothing at all on screen and it sat dead under the finger. That is
    // precisely when people reach for it, on a banner that lands every launch.
    // Drop the animation on first touch, and latch it off: letting the name
    // back into the style would replay the drop from the top.
    animation: grabbed ? "none" : undefined,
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
          onTouchCancel={onTouchEnd}
        >
          <span className="diag-toast-grab" aria-hidden="true" />
          <div className="diag-toast-row">
            <button className="diag-toast-open" onClick={open}>
              <span className="diag-toast-icon" aria-hidden="true">
                <TargetIcon size={26} />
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
              {/* Whole phrases through tf(): a count assembled in a template is one text
                  node no dictionary key equals, so the heading stayed English abroad. */}
              {resuming
                ? left === 1
                  ? "Skill check — 1 take left"
                  : tf("Skill check — {n} takes left", { n: left })
                : tf("Skill check — {n} short takes", { n: probes.length })}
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
            {/* The one way onto the foundation ladder, put exactly where the wall
                is. Probe one asks for a one-octave scale in tune at ♩=60; someone
                in their first weeks fails all six, three times each, and ends up
                with a skill map seeded from that. This is the honest answer for
                them, and it's a text button rather than a screen of options —
                a beginner should meet fewer choices, not more. */}
            {!resuming && (
              <button
                className="text-btn"
                style={{ width: "100%", marginTop: 10 }}
                onClick={() => {
                  useFoundation.getState().begin();
                  // They just told us they're brand new — that's the clearest
                  // signal the app will ever get, so set Beginner grading
                  // (±20/40¢) on the spot rather than scoring their first-ever
                  // notes at Standard. Only when nothing was chosen before:
                  // an explicit Settings choice always stands.
                  if (loadSkillLevel() == null) {
                    useSkillLevel.getState().setLevel("beginner");
                  }
                  setPhase("idle");
                }}
              >
                I&apos;ve never played before →
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
