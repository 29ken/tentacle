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

const A4_OPTIONS = [438, 439, 440, 441, 442, 443];

const DONE_KEY = "tentacle.onboarded";
const A4_KEY = "tentacle.a4";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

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

/** The A4 chosen during Sound Check (442 default — orchestral common ground). */
export function preferredA4(): number {
  if (!canStore()) return 442;
  try {
    const v = Number(localStorage.getItem(A4_KEY));
    return A4_OPTIONS.includes(v) ? v : 442;
  } catch {
    return 442;
  }
}

type Step = 1 | 2 | 3;

export function SoundCheck({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>(1);
  const mic = useMicRms();
  const [micOk, setMicOk] = useState(false);
  const inputMs = useLatency((s) => s.inputMs);
  const setInputMs = useLatency((s) => s.setInputMs);
  const [calStatus, setCalStatus] = useState<"idle" | "running" | "done" | "error">(
    inputMs > 0 ? "done" : "idle",
  );
  const [calMsg, setCalMsg] = useState<string | null>(null);
  const [a4, setA4] = useState(preferredA4());

  // A real signal = the mic works. ~0.01 RMS is a quiet hum/note near the mic.
  useEffect(() => {
    if (mic.rms > 0.01) setMicOk(true);
  }, [mic.rms]);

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
    if (canStore()) {
      try {
        localStorage.setItem(A4_KEY, String(a4));
      } catch {
        /* ignore */
      }
    }
    markOnboarded();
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
          {micOk && <p className="status-ok" style={{ marginTop: 10 }}>Hearing you loud and clear.</p>}
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button className="primary" onClick={() => setStep(2)} disabled={!micOk}>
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
