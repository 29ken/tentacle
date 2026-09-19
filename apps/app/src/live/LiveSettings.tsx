/**
 * Live play-along settings: what to sound while you're scored (the accompaniment),
 * a headphone gate for the melody guide + multi-part accompaniment (so they don't
 * bleed into the mic), an optional "you play: [part]" picker for multi-part pieces,
 * and a one-tap mic/output latency calibration.
 *
 * `useLiveSettings` holds the state; `LiveSettingsBar` renders it. The host passes
 * `settings.accompaniment` into `live.start(timeline, { accompaniment })`.
 */
import { useCallback, useEffect, useState } from "react";
import { SilentModeNote, useOnSilent } from "../audio/silentModeNote.tsx";
import type { ScorePart } from "../api/client.ts";
import { partLabels } from "../library/partLabels.ts";
import { Select } from "../ui/Select.tsx";
import {
  DEFAULT_ACCOMPANIMENT,
  needsHeadphones,
  type AccompanimentOptions,
} from "./accompaniment.ts";
import { detectHeadphones, guideAllowed, knownOnSpeaker, type HeadphoneStatus } from "./headphones.ts";
import { measureRoundTripLatency } from "./latency.ts";
import { useLatency } from "./useLatency.ts";

export interface LiveSettings {
  accompaniment: AccompanimentOptions;
  setMetronome: (on: boolean) => void;
  setMelody: (on: boolean) => void;
  setAccompanimentOn: (on: boolean) => void;
  headphones: HeadphoneStatus | null;
  recheck: () => void;
  confirmed: boolean;
  setConfirmed: (on: boolean) => void;
  /** Whether guide audio (the melody guide / multi-part accompaniment) is allowed
   *  (headphones detected or confirmed). */
  canGuide: boolean;
  /** True when iOS authoritatively reports the loudspeaker — the confirmation is
   *  then disabled and the guide hard-blocked (it would bleed into the mic). */
  onSpeaker: boolean;
}

export function useLiveSettings(): LiveSettings {
  const [accompaniment, setAccompaniment] = useState<AccompanimentOptions>(DEFAULT_ACCOMPANIMENT);
  const [headphones, setHeadphones] = useState<HeadphoneStatus | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const recheck = useCallback(() => {
    void detectHeadphones().then(setHeadphones);
  }, []);

  useEffect(() => {
    recheck();
  }, [recheck]);

  const canGuide = guideAllowed(headphones, confirmed);
  const onSpeaker = knownOnSpeaker(headphones);

  // If headphones become unavailable, silence any speaker-unsafe audio (the melody
  // guide AND the multi-part accompaniment) to protect grading from mic bleed.
  useEffect(() => {
    if (!canGuide && needsHeadphones(accompaniment)) {
      setAccompaniment((a) => ({ ...a, melody: false, accompaniment: false }));
    }
  }, [canGuide, accompaniment]);

  return {
    accompaniment,
    setMetronome: (on) => setAccompaniment((a) => ({ ...a, metronome: on })),
    setMelody: (on) => setAccompaniment((a) => ({ ...a, melody: on && canGuide })),
    setAccompanimentOn: (on) => setAccompaniment((a) => ({ ...a, accompaniment: on && canGuide })),
    headphones,
    recheck,
    confirmed,
    setConfirmed,
    canGuide,
    onSpeaker,
  };
}

/** The multi-part picker inputs (see PlayAlong): the score's parts, which one the
 *  player plays, and a setter. Absent / fewer than two parts hides all part UI. */
export interface PartChoice {
  parts: ScorePart[];
  playPart: number;
  setPlayPart: (index: number) => void;
}

export function LiveSettingsBar({
  settings,
  disabled,
  partChoice,
}: {
  settings: LiveSettings;
  disabled?: boolean;
  partChoice?: PartChoice;
}) {
  const { accompaniment: a, canGuide } = settings;
  // Only a genuinely multi-part piece gets the "you play" picker + accompaniment
  // toggle; a single-part piece shows exactly what it always did.
  const multiPart = !!partChoice && partChoice.parts.length >= 2;
  const labels = multiPart ? partLabels(partChoice!.parts) : [];
  return (
    <div className="live-settings">
      {multiPart && (
        <div className="row" style={{ gap: 10, marginBottom: 6, flexWrap: "wrap", alignItems: "center" }}>
          <label className="a-ref">
            You play
            <Select
              value={String(partChoice!.playPart)}
              onChange={(v) => partChoice!.setPlayPart(Number(v))}
              disabled={disabled}
              options={partChoice!.parts.map((p, i) => ({ value: String(p.index), label: labels[i] }))}
            />
          </label>
          <span className="hint" style={{ fontSize: "0.75rem" }}>
            you're graded on this part; the others can play under you
          </span>
        </div>
      )}
      <div className="row" style={{ gap: 14, flexWrap: "wrap", alignItems: "center" }}>
        <span className="hint" style={{ minWidth: 86 }}>
          Play along:
        </span>
        <label className="check">
          <input
            type="checkbox"
            checked={a.metronome}
            disabled={disabled}
            onChange={(e) => settings.setMetronome(e.target.checked)}
          />
          Metronome
        </label>
        <label className="check" title={canGuide ? undefined : "Headphones required"}>
          <input
            type="checkbox"
            checked={a.melody}
            disabled={disabled || !canGuide}
            onChange={(e) => settings.setMelody(e.target.checked)}
          />
          Melody guide
        </label>
        {multiPart && (
          <label
            className="check"
            title={canGuide ? "Play the other parts under you" : "Headphones required"}
          >
            <input
              type="checkbox"
              checked={a.accompaniment}
              disabled={disabled || !canGuide}
              onChange={(e) => settings.setAccompanimentOn(e.target.checked)}
            />
            Accompaniment
          </label>
        )}
      </div>
      <div className="row" style={{ gap: 10, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
        <label
          className="check"
          title={settings.onSpeaker ? "Audio is on the speaker — connect headphones" : undefined}
        >
          <input
            type="checkbox"
            checked={settings.confirmed && !settings.onSpeaker}
            disabled={disabled || settings.onSpeaker}
            onChange={(e) => settings.setConfirmed(e.target.checked)}
          />
          I'm using headphones
        </label>
        <span className="hint" style={{ fontSize: "0.75rem" }}>
          {settings.onSpeaker
            ? "audio is on the speaker — guide off so it can't bleed into the mic"
            : settings.headphones?.likely
              ? `headphones detected (${settings.headphones.reason})`
              : canGuide
                ? "guide audio enabled"
                : "guide audio needs headphones (would bleed into the mic)"}
        </span>
        <button className="tonal" style={{ fontSize: "0.75rem" }} disabled={disabled} onClick={settings.recheck}>
          Re-check
        </button>
        <CalibrateLatencyButton disabled={disabled} />
      </div>
      {a.metronome && (
        <SilentModeNote>
          Your phone is on silent, so the metronome and accompaniment are muted — flip the
          ring/silent switch off to hear them.
        </SilentModeNote>
      )}
    </div>
  );
}

/** Standalone latency calibration button — speaker-only (mic must hear the clicks). */
export function CalibrateLatencyButton({ disabled }: { disabled?: boolean }) {
  const inputMs = useLatency((s) => s.inputMs);
  const setInputMs = useLatency((s) => s.setInputMs);
  const clear = useLatency((s) => s.clear);
  const routeName = useLatency((s) => s.routeName);
  const routeCalibrated = useLatency((s) => s.routeCalibrated);
  const syncRoute = useLatency((s) => s.syncRoute);
  const [status, setStatus] = useState<"idle" | "running" | "error">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  // Calibration plays clicks the mic must hear, so unlike everything else it cannot
  // run muted. On silent it is disabled with a hint to turn silent off — and because
  // this tracks the switch live, the button enables the instant silent is turned off.
  const onSilent = useOnSilent();

  // Apply the active output route's saved calibration on mount — AirPods and the
  // speaker differ by 100+ ms, so a route switch must not keep the old number.
  useEffect(() => {
    void syncRoute();
  }, [syncRoute]);

  const run = useCallback(async () => {
    setStatus("running");
    setMsg("Listening… keep quiet, speakers on");
    try {
      const res = await measureRoundTripLatency();
      if (res.clicksDetected < 2) {
        setStatus("error");
        setMsg("Couldn't hear the clicks — turn speakers up, remove headphones, retry");
        return;
      }
      setInputMs(res.inputMs);
      setStatus("idle");
      setMsg(`round-trip ${res.roundTripMs} ms → input ${res.inputMs} ms (${res.clicksDetected}/${res.clicksTotal})`);
    } catch (e) {
      setStatus("error");
      setMsg(e instanceof Error ? e.message : "calibration failed");
    }
  }, [setInputMs]);

  return (
    <span className="row" style={{ gap: 8, alignItems: "center" }}>
      <button
        className="tonal"
        style={{ fontSize: "0.75rem" }}
        disabled={disabled || status === "running" || onSilent}
        onClick={run}
      >
        {status === "running" ? "Calibrating…" : inputMs > 0 ? `Latency: ${inputMs} ms` : "Calibrate latency"}
      </button>
      {onSilent && status !== "running" && (
        <span className="hint" style={{ fontSize: "0.75rem" }}>
          🔇 turn off silent mode to calibrate — it has to play clicks the mic can hear
        </span>
      )}
      {!onSilent && status !== "running" && routeName && !routeCalibrated && (
        <span className="hint" style={{ fontSize: "0.75rem" }}>
          🎧 {routeName}: this output has no calibration of its own yet — recalibrate here
        </span>
      )}
      {inputMs > 0 && status !== "running" && (
        <button className="tonal" style={{ fontSize: "0.75rem" }} disabled={disabled} onClick={clear} title="Clear calibration">
          ✕
        </button>
      )}
      {msg && (
        <span className="hint" style={{ fontSize: "0.75rem", color: status === "error" ? "var(--status-bad)" : undefined }}>
          {msg}
        </span>
      )}
    </span>
  );
}
