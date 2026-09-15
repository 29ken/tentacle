/**
 * Sound Check — the guided first-run that makes the grade trustworthy.
 *
 * A bad mic setup is the #1 way practice-grading apps lose trust (mic placement
 * famously throws SmartMusic's scores). Three quick steps, all reusing existing
 * plumbing:
 *   1. Mic — permission + a live level meter (useMicRms).
 *   2. Timing — per-device round-trip latency calibration (live/latency.ts).
 *   3. Pitch — the A4 reference the player tunes to.
 * Offered once via a banner on the practice sections (persisted flag), and
 * re-runnable any time from Settings → Practice.
 */
import { useCallback, useEffect, useState } from "react";
import { useMicRms } from "../audio/useMicRms.ts";
import { measureRoundTripLatency } from "../live/latency.ts";
import { useLatency } from "../live/useLatency.ts";
import { A4_OPTIONS, loadA4, useA4 } from "../state/useA4.ts";
import { canStore } from "../state/canStore.ts";
import { track } from "../analytics/track.ts";
import { announce } from "../ui/announcer.ts";

const DONE_KEY = "tentacle.onboarded";

export function isOnboarded(): boolean {
  if (!canStore()) return true; // can't persist → don't nag every launch
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return true;
  }
}

export function markOnboarded(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    /* ignore */
  }
}

/** The A4 chosen during Sound Check (442 default — orchestral common ground).
 *  Now just the shared store's loader: every surface reads the same reference. */
export const preferredA4 = loadA4;

// Mic-level bands for the quality gate. The mic worklet reports RMS (not peak),
// so these are heuristic: "hot" is a loud-signal proxy for likely distortion, not
// true sample clipping, and there's no noise-floor check (that needs a silent
// baseline). True clip + noise-floor detection wants a peak signal from the
// worklet (audio/useMicRms — a karaoke follow-up). Tune once a real-mic corpus exists.
export const RMS_SILENT = 0.008; // below: essentially nothing coming through
export const RMS_QUIET = 0.02; // below (but audible): too quiet to grade reliably
export const RMS_HOT = 0.6; // above: very loud, likely to distort

export type MicLevel = "silent" | "quiet" | "good" | "hot";

/** What to do about the level — the line under the meter, and what is spoken. */
export function levelHint(level: MicLevel): string {
  switch (level) {
    case "silent":
      return "Play or hum a note — nothing's coming through yet.";
    case "quiet":
      return "A bit quiet — move the phone closer, or play a little louder.";
    case "hot":
      return "That's very loud — ease off, or move the phone back so it doesn't distort.";
    default:
      return "Good, clear level — that's what a trustworthy grade needs.";
  }
}

/** Classify a live RMS into a coaching band, so Sound Check can say *what* to fix
 *  instead of only "signal present". */
export function micLevel(rms: number): MicLevel {
  if (rms < RMS_SILENT) return "silent";
  if (rms < RMS_QUIET) return "quiet";
  if (rms > RMS_HOT) return "hot";
  return "good";
}

type Step = 1 | 2 | 3;

export function SoundCheck({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>(1);
  const mic = useMicRms();
  // True once the mic has heard a clear, good-level note — a stronger, more honest
  // gate than "any signal", so a phone across the room or a distorting input is caught.
  const [reachedGood, setReachedGood] = useState(false);
  const inputMs = useLatency((s) => s.inputMs);
  const setInputMs = useLatency((s) => s.setInputMs);
  const [calStatus, setCalStatus] = useState<"idle" | "running" | "done" | "error">(
    inputMs > 0 ? "done" : "idle",
  );
  const [calMsg, setCalMsg] = useState<string | null>(null);
  // Writes through the shared store, so the choice takes effect (and persists)
  // everywhere the moment it's tapped — the copy promises exactly that.
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);

  // Classify the live level so the guidance is actionable (too quiet / good / too
  // loud), and remember once a genuinely good level has been reached.
  const level = micLevel(mic.rms);
  useEffect(() => {
    if (level === "good") setReachedGood(true);
  }, [level]);

  // Spoken through the app's one permanent live region (ui/announcer.ts), not by
  // aria-live on the hint itself: the paragraph mounts with its first line already
  // inside, which a screen reader does not reliably announce, so the coaching a
  // blind player needs first — "nothing's coming through yet" — was the one line
  // never heard. Every band change after that is spoken the same way.
  const hinting = mic.status === "running" && !mic.error;
  useEffect(() => {
    if (hinting) announce(levelHint(level));
  }, [hinting, level]);

  // Stop the mic when leaving step 1.
  useEffect(() => {
    if (step !== 1) mic.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const calibrate = useCallback(async () => {
    setCalStatus("running");
    setCalMsg("Listening for clicks — stay quiet…");
    try {
      const res = await measureRoundTripLatency();
      if (res.clicksDetected < 2) {
        setCalStatus("error");
        setCalMsg("Couldn't hear the clicks. Turn speakers up (no headphones) and retry.");
        return;
      }
      setInputMs(res.inputMs);
      setCalStatus("done");
      setCalMsg(`Measured: ${res.inputMs} ms mic delay (${res.clicksDetected}/${res.clicksTotal} clicks heard).`);
    } catch (e) {
      setCalStatus("error");
      setCalMsg(e instanceof Error ? e.message : "Calibration failed.");
    }
  }, [setInputMs]);

  const finish = () => {
    markOnboarded();
    track("onboarding_completed");
    mic.stop();
    onDone();
  };

  const pct = Math.min(100, Math.round(mic.rms * 400));

  return (
    <div className="panel sound-check">
      <div className="row">
        <strong>Sound Check</strong>
        <span className="sc-steps mono">{step} / 3</span>
      </div>

      {step === 1 && (
        <>
          <h1 className="sc-title">1 · Your microphone</h1>
          <p className="hint" style={{ marginTop: 4 }}>
            Tentacle grades what the mic hears — let's make sure it hears you. Start the mic and
            play (or hum) a note.
          </p>
          <p className="hint" style={{ marginTop: 8 }}>
            Prop the phone about an arm's length away, screen toward you, on something solid that
            won't buzz — not flat on a resonant table.
          </p>
          <div className="row" style={{ marginTop: 14, gap: 12 }}>
            <button
              className="tonal"
              onClick={mic.status === "running" ? mic.stop : mic.start}
              disabled={mic.status === "requesting"}
            >
              {mic.status === "running" ? "Stop mic" : mic.status === "requesting" ? "Requesting…" : "Start mic"}
            </button>
            <div className="meter" aria-label="input level">
              <span style={{ width: `${pct}%` }} />
            </div>
          </div>
          {mic.error && <p className="status-bad mono">{mic.error}</p>}
          {hinting && (
            <p
              className={level === "hot" ? "status-bad" : level === "good" ? "status-ok" : "hint"}
              style={{ marginTop: 10 }}
            >
              {levelHint(level)}
            </p>
          )}
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button className="primary" onClick={() => setStep(2)} disabled={!reachedGood}>
              Next
            </button>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <h1 className="sc-title">2 · Your device's timing</h1>
          <p className="hint" style={{ marginTop: 4 }}>
            Every device hears with a small delay. Measuring it once makes rhythm grading honest.
            Speakers ON (no headphones), room quiet — you'll hear a few clicks.
          </p>
          <div className="row" style={{ marginTop: 14, gap: 12 }}>
            <button className="tonal" onClick={calibrate} disabled={calStatus === "running"}>
              {calStatus === "running" ? "Calibrating…" : calStatus === "done" ? "Re-calibrate" : "Calibrate"}
            </button>
            {calStatus === "done" && <span className="status-ok">Done — {inputMs} ms</span>}
          </div>
          {calMsg && (
            <p className={calStatus === "error" ? "status-bad" : "hint"} style={{ marginTop: 10 }}>
              {calMsg}
            </p>
          )}
          <div className="row" style={{ marginTop: 16, justifyContent: "space-between" }}>
            <button className="text-btn" onClick={() => setStep(3)}>
              Skip for now
            </button>
            <button className="primary" onClick={() => setStep(3)} disabled={calStatus !== "done"}>
              Next
            </button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <h1 className="sc-title">3 · Your tuning reference</h1>
          <p className="hint" style={{ marginTop: 4 }}>
            What A do you tune to? Most orchestras use 440–442 Hz. You can change this anywhere
            later.
          </p>
          <div className="segmented" role="radiogroup" aria-label="A4 reference" style={{ marginTop: 14 }}>
            {A4_OPTIONS.map((hz) => (
              <button
                key={hz}
                role="radio"
                aria-checked={a4 === hz}
                className={`segment ${a4 === hz ? "segment-active" : ""}`}
                onClick={() => setA4(hz)}
              >
                {hz}
              </button>
            ))}
          </div>
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button className="primary" onClick={finish}>
              All set
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The dismissible "set up your sound" nudge shown on practice sections pre-onboarding. */
export function SoundCheckBanner({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
  return (
    <div className="sc-banner">
      <div className="settings-row-text">
        <span className="settings-row-title">Set up your sound</span>
        <span className="settings-row-sub">
          60 seconds: mic check, timing calibration, tuning reference — so every grade is one you
          can trust.
        </span>
      </div>
      <div className="row" style={{ gap: 8, flex: "none" }}>
        <button className="text-btn" onClick={onDismiss}>
          Later
        </button>
        <button className="primary" onClick={onOpen}>
          Start
        </button>
      </div>
    </div>
  );
}
