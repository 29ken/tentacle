import { useEffect, useRef, useState } from "react";
import { recordBowTake } from "../api/student.ts";
import { subscribeSilent } from "../audio/silentGate.ts";
import { usePitch } from "../pitch/usePitch.ts";
import { MuteIcon } from "../ui/icons.tsx";
import { Select } from "../ui/Select.tsx";
import { resizeAccents, useMetronome, type Level } from "../metronome/useMetronome.ts";
import {
  AttackGuard,
  BOW_RMS_MIN,
  CAL_FRAMES,
  CLARITY_CLEAN,
  CLARITY_FLOOR,
  PitchDefectTracker,
  SCRATCH_CLARITY,
  StrokeTracker,
  calibrateMic,
  clamp01,
  score,
  spanForSensitivity,
  type BowMetrics,
  type MicCalibration,
  type Sample,
  type Tune,
} from "./bowScore.ts";
import { loadMicGain, saveMicGain } from "./micGain.ts";
import { useTf } from "../i18n.ts";

/**
 * Open-strings / bow-control warm-up — graded on-device. Each finished take is
 * reduced to one representative score (the median of the rolling meter over the
 * steadily-bowed span) and posted to the student model's bow_control skill via
 * recordBowTake; the on-device scoring itself is unchanged.
 *
 * Bow control is purely about HOW the bow is drawn, not WHICH note sounds. The
 * scoring engine lives in bowScore.ts: four strands (cleanliness, dynamic
 * evenness, pitch steadiness, continuity), each calibrated and adversarially
 * verified against the labeled single-fault recording set in
 * apps/server/recording_protocol/bow/ — see that file's header for the model
 * and scripts/bowcheck-analyze.mjs for the offline mirror that reproduces it
 * over any recording. Everything grades off the raw per-frame detector stream
 * (`onFrame`, which — unlike the gated reading — keeps the scratchy low-clarity
 * frames that ARE the bad bowing). Absolute intonation remains ungraded (the
 * pitch strand watches STEADINESS: on an open string only bow pressure can
 * move the pitch, so octave flips and >50¢ excursions are a bowing fault).
 *
 * A built-in metronome (same engine as the Metronome panel) runs alongside, so
 * the player can pace long down/up bows to a click while watching their control.
 */

/** Tuning rigs (the A/B toggles and the raw mic read-out) show in dev builds only —
 *  the reader here is 8-14. Compile-time constant, so production drops them entirely. */
const DEV = import.meta.env.DEV;

const WINDOW = 160; // ~frames kept for the rolling read (a few seconds at ~50fps)
const TICK_MS = 200; // score-recompute cadence; also the unit of "seconds bowed"
// Aggregation gates for the whole-take score sent to the student model. A tick is
// kept only when at least this much of the rolling window is sounding (steady
// bowing), so the median isn't dragged down by rests, the opening attack or the
// closing bow-lift; a take needs at least this many kept ticks before it's worth
// seeding the model. Tunable pedagogy knobs, like bowScore's calibration.
const MIN_SOUNDING_FRAMES = Math.floor(WINDOW / 2);
const MIN_TAKE_TICKS = 15; // ~3s of steady bowing
// With AEC on, the echo canceller spends its first seconds ADAPTING its filter to
// the speaker→mic path; until it converges the mic is suppressed/distorted and
// clarity reads artificially low, which (with the ~3s rolling window) shows as the
// score ramping up from ~30. So when AEC is on we discard frames for this long
// before grading begins — the metronome still clicks through it so AEC adapts to
// the real signal. Zero when AEC is off (the raw capture is clean from frame one).
const AEC_WARMUP_MS = 3000;
// Grading is held while the FIRST take on a device measures its mic (bowScore's
// calibrateMic → micGain.ts). Capped: if the player never gives the estimator a bow
// it can be sure of, start grading ungained rather than refuse to grade at all —
// ungained is exactly today's behaviour, so the cap can only cost the improvement.
const CAL_MAX_WAIT_MS = 12000;
// Frames straddling the gain ramp belong to neither level; drop them.
const GAIN_SETTLE_MS = 300;

const MIN_BPM = 30;
const MAX_BPM = 300;
const BEATS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const SUBDIVISIONS = [
  { value: "1", label: "Quarter" },
  { value: "2", label: "Eighths" },
  { value: "3", label: "Triplet" },
  { value: "4", label: "Sixteenths" },
];

const clampBpm = (n: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(n)));

/** Mean of the loudest quarter — the bow's own level, not the gaps between strokes.
 *  The same statistic calibrateMic sets the gain from, so the on-screen level and the
 *  calibration can never disagree about how loud this player is. */
function loudQuartileMean(xs: number[]): number {
  const s = [...xs].sort((a, b) => b - a).slice(0, Math.max(1, xs.length >> 2));
  return s.reduce((a, b) => a + b, 0) / s.length;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function verdict(bow: number): { label: string; cls: string } {
  if (bow >= 80) return { label: "Smooth, even bow — lovely tone", cls: "in-tune" };
  if (bow >= 55) return { label: "Decent — keep the pressure and speed steady", cls: "near-tune" };
  return {
    label: "Uneven, scratchy or bouncing — slow down, keep the bow planted and even",
    cls: "off-tune",
  };
}

/**
 * Drives the warm-up as a placement probe: `tag` rides along on the bow take so
 * the server can tick that probe off, and `onGraded` hands the caller a `commit`
 * it can hold — the skill check only sends the take the player keeps, so a
 * retried attempt never seeds the model. Fires only once a take actually cleared
 * the length gate, so ending an empty run doesn't skip the probe. Absent = the
 * ordinary interactive warm-up, which commits immediately as before.
 */
export interface BowPreset {
  bpm?: number;
  beatsPerBow?: number;
  tag?: string;
  /** Which attempt at this probe this is (1-based); recorded on the kept take. */
  attempt?: number;
  onGraded?: () => void;
  /** Take custody of the take instead of sending it — see ScalePreset.holdTake.
   *  A caller that takes custody also owns advancing (`onGraded` is not fired). */
  holdTake?: (commit: () => void) => void;
}

export function BowCheck({
  onStarted,
  preset,
}: { onStarted?: () => void; preset?: BowPreset } = {}) {
  const samplesRef = useRef<Sample[]>([]);
  const tf = useTf();
  // Streaming per-take state: the attack guard (break grading), the pitch-defect
  // reference, and the stroke segmenter (whose completed-stroke CVs accumulate for
  // the whole take, not just the rolling window). All reset on Start.
  const guardRef = useRef(new AttackGuard());
  const pitchRef = useRef(new PitchDefectTracker());
  const strokesRef = useRef(new StrokeTracker());
  // Whole-take aggregation for the student model: the live meter is a ~3s rolling
  // window, so its LAST value reflects only the final seconds (often a bow-lift).
  // We collect the score on every steadily-bowed tick and submit their median.
  const takeScoresRef = useRef<number[]>([]);
  const stringTallyRef = useRef<Record<string, number>>({});
  const lastMetricsRef = useRef<BowMetrics | null>(null);
  const [metrics, setMetrics] = useState<BowMetrics | null>(null);
  const [liveClarity, setLiveClarity] = useState(0);
  // The browser/OS echo canceller can subtract the metronome click the phone plays
  // through its own speaker, so it doesn't bleed into the mic and read as scratch.
  // Read at mic open, so it only applies on the next Start (the checkbox is locked
  // while running). DEFAULT OFF: on-device A/B found AEC is speech-tuned and smooths
  // the tone uniformly — it lifted BOTH clean bowing (~+7) and deliberate scratch
  // (~+5-10), compressing the good-vs-scratch gap this check exists to measure, and
  // its warm-up (AEC_WARMUP_MS) blunts how fast a bad stroke shows. Bow control wants
  // the raw signal; use headphones if the click bleed ever matters. Toggle on to A/B.
  const [echoCancel, setEchoCancel] = useState(false);
  // Continuity (bounce) grading — A/B toggle + on-device sensitivity. Unlike the AEC
  // checkbox these can be changed WHILE running: the score reads them live (via a ref
  // the interval reads each tick), so the number responds to the slider in real time,
  // which is exactly what's needed to dial in the threshold against a real bounce.
  const [gradeBounce, setGradeBounce] = useState(true);
  const [bounceSens, setBounceSens] = useState(50);
  const tuneRef = useRef<Tune>({ roughnessSpan: spanForSensitivity(50), gradeBounce: true });
  tuneRef.current = { roughnessSpan: spanForSensitivity(bounceSens), gradeBounce };
  // performance.now() before which frames are dropped (AEC convergence — see
  // AEC_WARMUP_MS). `warming` drives the on-screen "Warming up…" hint.
  const gradeFromRef = useRef(0);
  const [warming, setWarming] = useState(false);
  // Mic diagnostic (see `level` below). `sounding` is decided by an ABSOLUTE rms
  // threshold (BOW_RMS_MIN), so how loudly the player happens to be captured
  // decides whether they are graded at all — and the offline level sweep
  // (scripts/bowcheck-replay.mjs --sweep) shows the cliff is only ~3 dB wide:
  // 18 dB down from the calibration recordings everything still works, 21 dB down
  // the score flickers on for barely half the ticks and NOTHING is filed. These
  // numbers say which side of that cliff this phone, this room and this player
  // actually sit on — the recordings can't, since they were captured by Voice
  // Memos (its own AGC) rather than by this mic with autoGainControl:false.
  const startedAtRef = useRef(0);
  const firstFrameMsRef = useRef<number | null>(null);
  const [level, setLevel] = useState<{ rms: number; overGate: number; micMs: number } | null>(null);
  // ── mic calibration ──────────────────────────────────────────────────────────
  // The gate `level` is measured against is ABSOLUTE, so the diagnostic above was
  // only ever a way to SEE the problem. This fixes it: one input gain, measured from
  // the player's own bowing, that puts this phone/room/player at the level the four
  // strands were calibrated against. Fixed for the whole take — see calibrateMic for
  // why that matters (a time-varying gain is AGC and would erase the very dynamics
  // evenness grades).
  const calRmsRef = useRef<number[]>([]); // rolling raw rms, as captured
  const gainRef = useRef(1); // gain currently applied to the input
  const calibratingRef = useRef(false); // holding grading for the first measurement
  const [calibrating, setCalibrating] = useState(false);
  // Latest successful measurement of this take, saved on stop so the NEXT take opens
  // already calibrated. Deliberately not applied mid-take: converging over one run is
  // worth far more than a gain that moves while it is being graded.
  const pendingCalRef = useRef<MicCalibration | null>(null);
  // usePitch's setter, reached through a ref because onFrame is passed INTO the same
  // call that returns it.
  const setGainRef = useRef<((g: number) => void) | null>(null);

  /** Lock this take's input gain. Called once, from the pre-roll. */
  const applyCalibration = (m: MicCalibration) => {
    pendingCalRef.current = m;
    calibratingRef.current = false;
    setCalibrating(false);
    if (m.gain === gainRef.current) return;
    gainRef.current = m.gain;
    setGainRef.current?.(m.gain);
    // Frames straddling the ramp are at neither level, and what the calibrator
    // collected before it is at the old one — hold grading over the change and
    // start the room/bow measurement again underneath the new gain.
    gradeFromRef.current = Math.max(gradeFromRef.current, performance.now() + GAIN_SETTLE_MS);
    calRmsRef.current = [];
  };

  // Built-in metronome to pace the bows.
  const [bpm, setBpm] = useState(preset?.bpm ?? 60);
  const [beatsPerBar, setBeatsPerBar] = useState(preset?.beatsPerBow ?? 4);
  const [subdivision, setSubdivision] = useState(1);
  const [accents, setAccents] = useState<Level[]>(() => resizeAccents([], 4));
  const metro = useMetronome({ bpm, beatsPerBar, subdivision, sound: "click", accents });

  const { status, reading, error, start, stop, setInputGain } = usePitch({
    // EXPERIMENT (bow control only): let AEC try to subtract the metronome click.
    echoCancellation: echoCancel,
    // Grade off the RAW frame stream, not the gated reading: a scratch drops
    // clarity below the display gate, and onReading would silently drop exactly
    // those frames — so the score must come from onFrame to see the bad bowing.
    onFrame: ({ clarity, rms, hz }) => {
      // Stamp when audio actually began flowing: tapping Start only *begins*
      // getUserMedia + AudioContext + addModule, and none of that is visible to a
      // recording, so this is the one place the mic-open delay can be measured.
      if (firstFrameMsRef.current === null) {
        firstFrameMsRef.current = performance.now() - startedAtRef.current;
      }
      const sounding = rms >= BOW_RMS_MIN;
      // Live meter shows raw clarity while bowing, so it dives on a scratch.
      setLiveClarity(sounding ? clarity : 0);
      // Feed the mic calibrator EVERY frame, gated or not: it reads the player's level
      // off the loud quartile and the room floor off the quiet tenth, so the gaps
      // between strokes are half of what it needs.
      const cal = calRmsRef.current;
      cal.push(rms);
      if (cal.length > CAL_FRAMES) cal.shift();
      // First take on this device: nothing is graded until the level is settled, since
      // a score measured at the wrong level is worse than no score — it is a WRONG one
      // (a bounce reads 82 instead of 41 when the capture is quiet).
      if (calibratingRef.current) {
        const m = calibrateMic(cal, gainRef.current);
        if (m) applyCalibration(m);
        else if (performance.now() - startedAtRef.current >= CAL_MAX_WAIT_MS) {
          // Never heard a bow it could be sure of. Grade ungained — that is exactly
          // the behaviour before any of this existed — and store nothing.
          calibratingRef.current = false;
          setCalibrating(false);
        }
        return;
      }
      // Drop frames while AEC is still converging — they'd drag the score down.
      if (performance.now() < gradeFromRef.current) return;
      // Per-frame strand verdicts ride on the sample so the rolling window can
      // recompute rates without re-running the trackers.
      const brk = guardRef.current.push(sounding) ? clarity < SCRATCH_CLARITY : null;
      const defect = pitchRef.current.push(hz, clarity, rms);
      strokesRef.current.push(rms);
      const buf = samplesRef.current;
      // Record silent gaps too (sounding=false): the clarity stats skip them, but the
      // amplitude envelope needs them so a bouncing bow's dropouts count against
      // continuity. A genuine rest just decays the score toward "—" as voiced frames
      // roll out of the window.
      buf.push({ clarity, rms, sounding, brk, defect });
      if (buf.length > WINDOW) buf.shift();
    },
  });
  setGainRef.current = setInputGain;
  const running = status === "running";
  // Latest note reading, read inside the score interval without making it a dep.
  const readingRef = useRef(reading);
  readingRef.current = reading;

  // The pacing click runs through the metronome engine, whose output is gated by
  // the ring/silent switch (audio/silentGate.ts), so on silent it is muted while
  // the mic keeps grading. Note that so the silence reads as intentional. Subscribing
  // to the gate keeps it live, so the note tracks the switch the moment it flips.
  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);

  // Report a genuine start so a practice "warm-up" step checks itself off — only
  // once the player taps Start (mic + metronome running), never just on open.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (running) onStartedRef.current?.();
  }, [running]);

  // Recompute the rolling score a few times a second while bowing. Also clears the
  // AEC warm-up flag once its window has elapsed (frames start being graded then).
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      if (warming && performance.now() >= gradeFromRef.current) setWarming(false);
      const m = score(samplesRef.current, strokesRef.current.liveCvs(), tuneRef.current);
      setMetrics(m);
      // Aggregate the take: keep this tick's score only when the window is mostly
      // sounding (steady bowing), so the median isn't pulled down by rests, the
      // opening attack or the closing bow-lift. Tally the open string too.
      const sounding = samplesRef.current.reduce((n, s) => n + (s.sounding ? 1 : 0), 0);
      // Mic diagnostic: the loudest recent frames (the bow's actual level, not the
      // gaps between strokes) against the gate that decides whether any of this is
      // graded, plus how much of the window clears that gate.
      const buf = samplesRef.current;
      if (buf.length) {
        setLevel({
          rms: loudQuartileMean(buf.map((s) => s.rms)),
          overGate: sounding / buf.length,
          micMs: firstFrameMsRef.current ?? 0,
        });
      } else if (calibratingRef.current && calRmsRef.current.length) {
        // Nothing is graded during the pre-roll, so the readout would go blank exactly
        // when a player with a dead or covered mic most needs to see a number.
        const c = calRmsRef.current;
        setLevel({
          rms: loudQuartileMean(c),
          overGate: c.filter((r) => r >= BOW_RMS_MIN).length / c.length,
          micMs: firstFrameMsRef.current ?? 0,
        });
      }
      // Re-measure the mic for the NEXT take. Never applied to this one: a gain that
      // moves while it is being graded is AGC, and converging over one run is worth
      // more than that. Null (a window with no clear bow in it) keeps the last value.
      if (!calibratingRef.current) {
        const m = calibrateMic(calRmsRef.current, gainRef.current);
        if (m) pendingCalRef.current = m;
      }
      // `m.warm` matters as much as the sounding gate: a strand that hasn't warmed
      // up scores a neutral 1.0, which reads as PERFECT, so a cold tick is an
      // inflated one. Folding those into the median is what let a deliberate
      // swell-and-fade submit 94 when its graded ticks were worth 68.
      if (m && m.warm && sounding >= MIN_SOUNDING_FRAMES) {
        takeScoresRef.current.push(m.bow);
        lastMetricsRef.current = m;
        const name = readingRef.current?.name;
        if (name) stringTallyRef.current[name] = (stringTallyRef.current[name] ?? 0) + 1;
      }
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [running, warming]);

  // Reduce the finished take to one representative score and hand it to the student
  // model. Best-effort: signed-out or too-short takes simply don't seed anything.
  const submitTake = () => {
    const scores = takeScoresRef.current;
    if (scores.length < MIN_TAKE_TICKS) return; // too little steady bowing to grade
    const tally = stringTallyRef.current;
    const string = Object.keys(tally).sort((a, b) => (tally[b] ?? 0) - (tally[a] ?? 0))[0];
    const m = lastMetricsRef.current;
    const commit = () => {
      void recordBowTake({
        bow: median(scores),
        soundingSeconds: scores.length * (TICK_MS / 1000),
        cleanliness: m?.cleanliness,
        evenness: m?.evenness,
        pitch: m?.pitch,
        continuity: m?.continuity,
        string,
        bpm,
        tag: preset?.tag,
        attempt: preset?.attempt,
      });
    };
    // The skill check takes custody so it can drop a retried attempt; the ordinary
    // warm-up (and any client predating holdTake) sends straight away.
    if (preset?.holdTake) preset.holdTake(commit);
    else {
      commit();
      preset?.onGraded?.();
    }
  };

  const begin = () => {
    samplesRef.current = [];
    guardRef.current = new AttackGuard();
    pitchRef.current = new PitchDefectTracker();
    strokesRef.current = new StrokeTracker();
    takeScoresRef.current = [];
    stringTallyRef.current = {};
    lastMetricsRef.current = null;
    setMetrics(null);
    startedAtRef.current = performance.now();
    firstFrameMsRef.current = null;
    setLevel(null);
    // Hold grading through the AEC convergence window (none when AEC is off).
    gradeFromRef.current = performance.now() + (echoCancel ? AEC_WARMUP_MS : 0);
    setWarming(echoCancel);
    // Open the mic at the gain this device already measured, so every take after the
    // first grades from frame one exactly as before. Only a device that has never
    // been measured pays the pre-roll.
    calRmsRef.current = [];
    pendingCalRef.current = null;
    const stored = loadMicGain();
    gainRef.current = stored ?? 1;
    setInputGain(gainRef.current);
    calibratingRef.current = stored === null;
    setCalibrating(stored === null);
    void start();
    void metro.start();
  };
  const end = () => {
    submitTake();
    stop();
    metro.stop();
    setLiveClarity(0);
    setWarming(false);
    // Keep what this take learned about the mic for the next one.
    const cal = pendingCalRef.current;
    if (cal) saveMicGain(cal.gain);
    calibratingRef.current = false;
    setCalibrating(false);
  };

  const changeBeats = (n: number) => {
    setBeatsPerBar(n);
    setAccents((prev) => resizeAccents(prev, n));
  };
  const cycleAccent = (i: number) =>
    setAccents((prev) => {
      const next = [...prev];
      next[i] = (((next[i] ?? 1) + 2) % 3) as Level; // 2→1→0→2
      return next;
    });

  const v = metrics ? verdict(metrics.bow) : null;
  // Show the meter through the same tone ramp the score uses, so it reads honest.
  const toneFill = clamp01((liveClarity - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));

  return (
    <div className="panel bowcheck">
      <div className="row">
        <strong>Open strings &amp; bow control</strong>
        <button className="primary" onClick={running ? end : begin}>
          {running ? "Stop" : status === "requesting" ? "Starting…" : "Start"}
        </button>
      </div>

      {onSilent && (
        <p
          className="hint"
          style={{
            marginTop: 8,
            padding: "6px 10px",
            borderRadius: 8,
            background: "var(--md-surface-container-high)",
          }}
        >
          <MuteIcon size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />
          Your phone is on silent, so the metronome click is muted (you can still bow to it
          on screen) — flip the ring/silent switch off to hear it.
        </p>
      )}

      <p className="hint">
        Bow long, even open strings (G, D, A, E) to the click. Aim for a clean, steady tone — keep
        the meter high and still. Scored purely on bowing — clean tone, even volume, steady pitch,
        no bouncing. Intonation is not graded here.
      </p>

      {/* The A/B rigs below are for whoever is TUNING the check, not for the 8-14 year
          old taking it: a child could silently switch a whole scoring strand off or
          move the threshold mid-take, and the score was still filed to the student
          model with no record of the setting. Dev builds only — `import.meta.env.DEV`
          is a compile-time constant, so this folds away in production (same trick as
          library/pdfjs.ts). Production therefore always gets the calibrated defaults:
          AEC off, bounce graded, sensitivity 50. */}
      {DEV && (
        <>
          {/* EXPERIMENT: A/B the echo canceller (does it remove the metronome bleed?). */}
          <label className="hint bow-echo-toggle">
            <input
              type="checkbox"
              checked={echoCancel}
              disabled={running}
              onChange={(e) => setEchoCancel(e.target.checked)}
            />{" "}
            Cancel metronome echo (AEC){running ? " — stop to change" : ""}
          </label>

          {/* Continuity (bounce) grading — A/B toggle + live sensitivity. The default (50)
              is calibrated against the recorded bounce take (see bowScore.ts); the slider
              stays adjustable-while-running for on-device fine-tuning. */}
          <label className="hint bow-echo-toggle">
            <input
              type="checkbox"
              checked={gradeBounce}
              onChange={(e) => setGradeBounce(e.target.checked)}
            />{" "}
            Grade bounce (continuity)
          </label>
          {gradeBounce && (
            <label className="hint" style={{ display: "block", marginTop: 6 }}>
              Bounce sensitivity: {bounceSens}
              <input
                className="metro-slider"
                type="range"
                min={0}
                max={100}
                value={bounceSens}
                onChange={(e) => setBounceSens(Number(e.target.value))}
                aria-label="Bounce sensitivity"
                style={{ marginTop: 4 }}
              />
            </label>
          )}
        </>
      )}

      <div className={`bow-score ${v?.cls ?? ""}`}>
        <span className="bow-score-num mono">{metrics ? metrics.bow : "—"}</span>
        <span className="bow-score-unit">/ 100 bow control</span>
      </div>

      {running && calibrating && (
        <p className="hint">Getting your bow level… bow a few long strokes to start.</p>
      )}
      {warming && !calibrating && (
        <p className="hint">Warming up the echo canceller… keep bowing.</p>
      )}
      {running && !warming && !calibrating && metrics && !metrics.warm && (
        <p className="hint">Listening… this number isn't a verdict yet.</p>
      )}

      {/* Mic diagnostic — is this phone/room/player loud enough to be graded at all?
          `over` is the share of the rolling window clearing BOW_RMS_MIN; the score
          needs 12 such frames to show a number and 80 for the tick to count toward
          the take, so a low `over` is the score refusing to appear or flickering.
          Headroom under ~3 dB is the cliff the offline level sweep found. */}
      {DEV && running && level && (
        <p className="hint mono">
          mic {(level.micMs / 1000).toFixed(1)}s · level {level.rms.toFixed(4)} (
          {level.rms > 0 ? (20 * Math.log10(level.rms / BOW_RMS_MIN)).toFixed(1) : "—"} dB over
          gate) · {Math.round(level.overGate * 100)}% of window sounding · gain ×
          {gainRef.current.toFixed(1)}
          {pendingCalRef.current?.roomLimited ? " (room-limited)" : ""}
        </p>
      )}

      {/* Live tone meter (clarity, tone-mapped) — keep it high and steady. */}
      <div className="tuner-signal" aria-label="Tone cleanliness">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(toneFill * 100)}%` }} />
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <span className="hint">
          {running
            ? reading
              ? `${reading.name}${reading.octave} · cleanliness ${Math.round(
                  (metrics?.cleanliness ?? 0) * 100,
                )}% · evenness ${Math.round((metrics?.evenness ?? 0) * 100)}% · pitch ${Math.round(
                  (metrics?.pitch ?? 0) * 100,
                )}%${
                  gradeBounce
                    ? ` · continuity ${Math.round((metrics?.continuity ?? 0) * 100)}%`
                    : ""
                }`
              : "Bow a string…"
            : "Tap Start and bow a long open string."}
        </span>
      </div>

      {v && <p className={`bow-verdict ${v.cls}`}>{v.label}</p>}
      {error && <p className="status-bad mono">{error}</p>}

      {/* Pacing metronome — same engine as the Metronome panel. */}
      <div className="bow-metro">
        <div className="metro-dots" role="group" aria-label="Beat">
          {accents.map((lvl, i) => (
            <button
              key={i}
              type="button"
              className={[
                "metro-dot",
                lvl === 2 ? "accent" : lvl === 0 ? "mute" : "normal",
                metro.beat === i ? "on" : "",
              ].join(" ")}
              aria-label={tf("Beat {n}", { n: i + 1 })}
              onClick={() => cycleAccent(i)}
            />
          ))}
        </div>

        <div className="metro-bpm">
          <button
            className="tonal metro-step"
            onClick={() => setBpm((x) => clampBpm(x - 1))}
            aria-label="Slower"
          >
            −
          </button>
          <div className="metro-readout">
            <span className="metro-num mono">{bpm}</span>
            <span className="metro-unit">BPM</span>
          </div>
          <button
            className="tonal metro-step"
            onClick={() => setBpm((x) => clampBpm(x + 1))}
            aria-label="Faster"
          >
            +
          </button>
        </div>

        <input
          className="metro-slider"
          type="range"
          min={MIN_BPM}
          max={MAX_BPM}
          value={bpm}
          onChange={(e) => setBpm(Number(e.target.value))}
          aria-label="Tempo"
        />

        <div className="metro-grid">
          <label className="a-ref">
            Beats
            <Select
              value={String(beatsPerBar)}
              onChange={(val) => changeBeats(Number(val))}
              options={BEATS_OPTIONS.map((b) => ({ value: String(b), label: String(b) }))}
            />
          </label>
          <label className="a-ref">
            Subdivide
            <Select
              value={String(subdivision)}
              onChange={(val) => setSubdivision(Number(val))}
              options={SUBDIVISIONS}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
