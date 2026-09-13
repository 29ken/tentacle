import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { detectAudioRoute } from "../audio/audioRoute.ts";
import { usePitch, type PitchFrame } from "../pitch/usePitch.ts";
import { type NoteReading } from "../pitch/notes.ts";
import {
  clockCorrectionMs,
  detectOnsets,
  matchOnsetTimings,
  measureClickOffsetMs,
  type RawFrame,
} from "./onsets.ts";
import {
  centsCredit,
  centsToTarget,
  chordVoiceCents,
  driftBands,
  gradeCents,
  overallScore,
  round1,
  timingCredit,
  type Grade,
} from "../scoring/grade.ts";
import { analyzeChord, isMasked } from "./chordReader.ts";
import {
  startAccompaniment,
  DEFAULT_ACCOMPANIMENT,
  type AccompanimentHandle,
  type AccompanimentOptions,
} from "./accompaniment.ts";
import { latencyForRun, useLatency } from "./useLatency.ts";
import {
  CARRYOVER_LAG_MS,
  MIN_RHYTHM_COVERAGE,
  rebaseCents,
  splitAtBoundaries,
  summarizeCents,
  summarizeTimingCovered,
  type RhythmSummary,
  type TimedCents,
} from "./liveMetrics.ts";
import { countInBeatsFor, soundingHzsFor, targetHzFor, type PlayTimeline } from "./timeline.ts";
import { clickIndex } from "./metronome.ts";
import { stallVerdict } from "./runStall.ts";
import { useSkillLevel } from "../state/useSkillLevel.ts";
import { useStudioSession } from "../state/useStudioSession.ts";

/** Default count-in length when a piece's bar length is unknown. The real count
 *  is one bar less any pickup (see `countInBeatsFor`) — 4 beats in 4/4, 3 in 3/4,
 *  fewer when the piece opens on an anacrusis — and is also the lead-in present in
 *  a recorded take, so the playback-cursor mapping can offset past it. */
export const COUNT_IN_BEATS = 4;

export type LivePhase = "idle" | "countin" | "playing" | "done";

/** Grade of a single timeline slot. "rest" = not played, excluded from the score. */
export type LiveGrade = Grade | "missing" | "rest" | null;

/** One voice of a double stop, graded on its own (low→high in `LiveNoteState.voices`).
 *  `cents` is drift-from-concert for the anchor, interval-vs-just for upper voices
 *  (see chordVoiceCents); a masked/unheard voice is `{ grade: "missing", cents: null }`. */
export interface LiveVoice {
  grade: LiveGrade;
  cents: number | null;
}

/** Weakest-first rank for folding voice grades into the parent (higher = worse),
 *  mirroring the server's _GRADE_RANK. */
const LIVE_GRADE_RANK: Record<string, number> = { green: 0, yellow: 1, red: 2, missing: 3 };

export interface LiveNoteState {
  note: string;
  isRest: boolean;
  grade: LiveGrade; // null = not yet reached
  cents: number | null;
  /** Per-voice breakdown for a double stop (low→high), else absent. The parent
   *  `grade` is the weakest heard voice and `cents` the anchor's, so every existing
   *  single-grade consumer keeps working; this only ADDS the second voice's readout. */
  voices?: LiveVoice[];
  /** Peak-to-peak vibrato swing measured for this note, cents (null = not played). */
  extentCents: number | null;
  /** Onset offset vs the beat, ms (+ = late/dragging, − = early/rushing).
   *  Pinned live by boundary carryover when a neighbour's pitch crosses the
   *  window edge (see finalizeNote); every remaining played note is filled at
   *  finish from the raw-frame onset track (see onsets.ts), so repeated notes,
   *  detached bows, and entries after rests measure too. Null = no onset evidence. */
  timingMs?: number | null;
}

/** Take-level tone readout, computed when a run completes. */
export interface LiveTone {
  /** Median vibrato extent across played notes (±half shown in the UI). */
  vibratoCents: number;
  /** Median within-note steadiness across played notes. */
  steadinessCents: number;
}

export interface LiveScoreState {
  phase: LivePhase;
  countdown: number;
  index: number;
  notes: LiveNoteState[];
  overall: number | null;
  /** The score's three parts, kept apart. Null until the take is graded. */
  parts: ScoreParts | null;
  tone: LiveTone | null;
  /** Take-level rhythm readout (notes measurably off the beat), null when clean —
   *  so a right-note-wrong-time take reads "in tune, but late", not "out of tune". */
  rhythm: RhythmSummary | null;
  a4: number;
  /** Metronome click index from the top of the count-in (-1 when not running) —
   *  drives the on-screen metronome pulse. Beats `0..countInBeats-1` are the
   *  count-in; `countInBeats` is the top of the piece. */
  beat: number;
  /** Count-in length actually used for this run (one bar) — for the metronome. */
  countInBeats: number;
  /** Bar length in beats, so the metronome can show/accent the right beat count. */
  beatsPerMeasure: number;
  /** Anacrusis length (beats before the first downbeat), for metronome accents. */
  pickupBeats: number;
  /** True when the run ended early via "Stop & analyze": the score covers only
   *  the notes reached, and the rest of the piece is excluded (not counted as
   *  missed). False for a natural completion or a freshly reset run. */
  partial: boolean;
  /** Milliseconds from the start of the recording to the piece's beat 0 (i.e. the
   *  count-in lead the mic captured before the first note), or null if unknown.
   *  Sent to the server so the deep report skips the count-in instead of grading
   *  the score grid against it. */
  recordingLeadMs: number | null;
}

export interface UseLiveScore extends LiveScoreState {
  status: string;
  error: string | null;
  /** Object URL of the just-played take, for hear-yourself-back (null until a run ends). */
  recordingUrl: string | null;
  setA4: (hz: number) => void;
  /** Begin a graded play-along. `accompaniment` controls what sounds while you play;
   *  `accompanimentParts` is the merged OTHER-parts timeline sounded under the player
   *  when `accompaniment.accompaniment` is on (a multi-part piece); `expressive`
   *  forgives sharp leading/high notes for advanced players. */
  start: (
    timeline: PlayTimeline,
    opts?: {
      accompaniment?: AccompanimentOptions;
      accompanimentParts?: PlayTimeline | null;
      expressive?: boolean;
    },
  ) => Promise<void>;
  /** Abandon the run and reset to idle — no score. */
  stop: () => void;
  /** Stop here and grade only what was played so far (the rest of the piece is
   *  left out of the score), landing on the "done" phase like a natural finish. */
  finishHere: () => void;
  /**
   * The finished take as a JSON "rhythm bundle" — the timeline, the per-note
   * results, and the take-long raw frame log (the onset detector's exact
   * input). Exported from the done screen and replayed offline through
   * eval/rhythm to tune the detector constants against real playing without
   * re-recording. Null until a run has finished.
   */
  rhythmBundle: () => string | null;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Take-level tone from the per-note extents + steadiness (null if nothing played). */
export function computeTone(notes: LiveNoteState[], steadiness: number[]): LiveTone | null {
  const extents = notes.filter((n) => n.extentCents != null).map((n) => n.extentCents!);
  const steadies = steadiness.filter((s) => s != null && Number.isFinite(s));
  if (extents.length === 0) return null;
  return {
    vibratoCents: Math.round(median(extents) * 10) / 10,
    steadinessCents: Math.round(median(steadies) * 10) / 10,
  };
}

/**
 * Final take score: mean cents-credit across every PLAYABLE note. A missed note
 * (nothing confidently heard in its window) counts as 0 credit — a take that
 * skips half the piece must not score like one that nailed what little it played.
 *
 * `onlyGraded` is for "Stop & analyze": score just the notes actually reached
 * (grade !== null) and ignore the rest of the piece, so stopping early doesn't
 * tank the score with not-yet-played notes counted as missed.
 */
/**
 * The take's three parts, kept separate.
 *
 * `liveOverall` fuses these into one number — equal pitch/rhythm weight, then
 * completeness scales the whole result (see overallScore in grade.ts) — which is
 * why a beginner's score barely moves: a shaky note is docked on pitch AND drags
 * completeness across the whole take, so clean rhythm alone can't lift it far.
 * Reporting them apart is what lets a player see WHICH of the three moved, without
 * touching the fused number that XP, badges, personal bests and the gradebook are
 * all built on.
 */
export interface ScoreParts {
  /** Mean cents-credit over the notes actually heard, 0-100. */
  pitch: number;
  /** Heard ÷ playable, 0-1 — a missed note costs you here, not in `pitch`. */
  completeness: number;
  /** Mean timing credit 0-100, or null when no onset was measurable. */
  rhythm: number | null;
  /** The fused score of record: completeness · (PITCH_WEIGHT·pitch + RHYTHM_WEIGHT·rhythm) — see overallScore in grade.ts. */
  overall: number;
}

export function liveParts(
  notes: readonly LiveNoteState[],
  tl: PlayTimeline,
  a4: number,
  expressive: boolean,
  onlyGraded = false,
): ScoreParts {
  const playable = notes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => !n.isRest && (!onlyGraded || n.grade !== null));
  if (playable.length === 0) {
    return { pitch: 0, completeness: 0, rhythm: null, overall: 0 };
  }

  // Mirrors the server's build_report step for step (scoring.py), including WHERE it
  // rounds — pitch_score and rhythm are each rounded to 1dp BEFORE being combined.
  //   pitch_score  = mean cents-credit over the notes we actually heard
  //   completeness = heard / playable   (a missed note costs you here)
  //   overall      = completeness * (0.5 * pitch_score + 0.5 * rhythm)   [v2]
  const matched = playable.filter(({ n }) => n.cents != null);
  const pitchScore = matched.length
    ? round1(
        matched.reduce((s, { n, i }) => {
          const note = tl.notes[i];
          return (
            s + centsCredit(n.cents!, targetHzFor(note, a4), expressive, note.expressiveBonus ?? 0)
          );
        }, 0) / matched.length,
      )
    : 0;
  const completeness = matched.length / playable.length;

  // Rhythm is withheld — not scored 0 — when too few of the notes we heard were
  // actually timed. The same MIN_RHYTHM_COVERAGE already withholds the WORDS
  // (summarizeTimingCovered); leaving the NUMBER ungated let a take the detector
  // couldn't follow be marked from a stray onset or two. Measured on the `soft`
  // bundle: 1 of 15 notes timed, that one reading 441 ms out, rhythm 0.0 — and
  // since overall is completeness·(½·pitch + ½·rhythm), a pianissimo take lost
  // half its score to a verdict the app itself called untrustworthy. null falls
  // back to pitch alone, which `overallScore` already handles.
  const timings = playable.map(({ n }) => n.timingMs).filter((t): t is number => t != null);
  const covered = matched.length === 0 || timings.length / matched.length >= MIN_RHYTHM_COVERAGE;
  const rhythm =
    timings.length && covered
      ? round1(timings.reduce((s, t) => s + timingCredit(t), 0) / timings.length)
      : null;
  return {
    pitch: pitchScore,
    completeness,
    rhythm,
    overall: overallScore(pitchScore, rhythm, completeness),
  };
}

/** The fused score of record. Kept as its own export so every existing caller —
 *  and the server-parity tests — go on seeing exactly the same number. */
export function liveOverall(
  notes: readonly LiveNoteState[],
  tl: PlayTimeline,
  a4: number,
  expressive: boolean,
  onlyGraded = false,
): number {
  return liveParts(notes, tl, a4, expressive, onlyGraded).overall;
}

/** The output route's latency in ms (Bluetooth can be 150-250 ms) — the piece
 *  reaches the player's ear this long after it's scheduled, so the grading clock
 *  must shift with it. Read per-tick: outputLatency settles after playback starts. */
function outputDelayMs(acc: AccompanimentHandle | null): number {
  const ctx = acc?.ctx as (AudioContext & { outputLatency?: number }) | undefined;
  if (!ctx) return 0;
  const sec = ctx.outputLatency || ctx.baseLatency || 0;
  return Number.isFinite(sec) ? sec * 1000 : 0;
}

/** Nearest pitched (non-rest) note before/after `i`, or -1 — the boundary
 *  attribution needs the pitch a dragging/rushing player would carry over. */
function prevPitchedIndex(tl: PlayTimeline, i: number): number {
  for (let j = i - 1; j >= 0; j--) if (!tl.notes[j].isRest) return j;
  return -1;
}
function nextPitchedIndex(tl: PlayTimeline, i: number): number {
  for (let j = i + 1; j < tl.notes.length; j++) if (!tl.notes[j].isRest) return j;
  return -1;
}

export function useLiveScore(): UseLiveScore {
  const timelineRef = useRef<PlayTimeline | null>(null);
  // The finished run's timeline, kept after `finish` nulls timelineRef (which
  // doubles as the "run is live" flag) — the rhythm-bundle export needs it.
  const doneTimelineRef = useRef<PlayTimeline | null>(null);
  const beatMsRef = useRef(750);
  const pieceStartPerfRef = useRef(0); // performance.now() of beat 0 (top of piece)
  const indexRef = useRef(-1); // GRADING pointer (response clock — runs behind the ear)
  const displayIndexRef = useRef(-1); // note shown as active (heard clock — see tick)
  const playingSyncedRef = useRef(false); // "playing" phase pushed to the UI yet?
  const countdownRef = useRef(-1); // last countdown digit shown (dedupe per-frame sets)
  const countInBeatsRef = useRef(COUNT_IN_BEATS); // this run's count-in (one bar)
  const beatRef = useRef(-1); // last metronome click pushed to the UI (dedupe sets)
  const targetHzRef = useRef(0); // 0 = rest or in a gap → readings aren't graded
  const bufRef = useRef<TimedCents[]>([]); // timed cents readings for the current note
  // Double-stop grading (score-informed, on-device — see chordReader.ts). While the
  // current note is a double stop, `chordTargetsRef` holds every expected pitch
  // (low→high) and `chordBufsRef` collects a per-voice cents buffer read from the
  // window's FFT each hop. Empty/[] for single notes → the monophonic path is untouched.
  const chordTargetsRef = useRef<number[]>([]);
  const chordBufsRef = useRef<TimedCents[][]>([]);
  // Rushed frames peeled off the PREVIOUS window's tail (already rebased to the
  // note they belong to) — prepended to that note's evidence when it finalizes.
  const seedRef = useRef<{ index: number; frames: TimedCents[] } | null>(null);
  // Raw, ungated per-hop frames for the WHOLE take (incl. rests and gaps, where
  // onReading drops readings) — the finish-time onset pass measures every note's
  // timing from this. ~47 hops/sec, so even a 10-minute take stays tiny.
  const frameLogRef = useRef<RawFrame[]>([]);
  const steadyRef = useRef<number[]>([]); // per-note within-note steadiness (cents)
  const expressiveRef = useRef(false); // forgive sharp leading/high notes when set
  const rafRef = useRef<number | null>(null);
  // performance.now() of the last animation frame — the only way to tell a run that is
  // being played from one whose page was frozen mid-take (see runStall.ts).
  const lastFrameRef = useRef(0);
  // Did the page report going hidden since that frame? A long gap is only held against
  // the run together with this: a backgrounded app says so before it freezes, while a
  // busy main thread (OSMD engraving the whole score under a cold-mounted stage) never
  // does — and that pass used to be convicted as a frozen page and cost the take.
  const hiddenSinceFrameRef = useRef(false);
  const accRef = useRef<AccompanimentHandle | null>(null);
  const a4Ref = useRef(442);
  // Lead-in (ms) the recording captured before beat 0 — beatZeroPerf minus when
  // recording started. Banked at run start, surfaced on "done" for the deep report.
  const recordingLeadMsRef = useRef<number | null>(null);

  // Per-device mic-capture latency (from calibration). Readings arrive this many ms
  // after the sound was made, so we shift the grading clock back by it — a reading
  // received now is graded against the note that was sounding `latency` ago. On top
  // of that sits the pitch pipeline's own deterministic lag (window + smoothing,
  // ~85 ms — known from constants, so even uncalibrated players get it compensated).
  const latencyMs = useLatency((s) => s.inputMs);
  const latencyMsRef = useRef(0);
  latencyMsRef.current = latencyMs;

  // Intonation strictness for the player's level (state/useSkillLevel). Read into
  // a ref so the RAF grading loop uses the latest without re-subscribing; an unset
  // level keeps the historical 15/35 bands, so existing users see no change.
  const gradeBands = useSkillLevel((s) => s.bands);
  const bandsRef = useRef(gradeBands);
  bandsRef.current = gradeBands;

  const [state, setState] = useState<LiveScoreState>({
    phase: "idle",
    countdown: 0,
    index: -1,
    notes: [],
    overall: null,
    parts: null,
    tone: null,
    rhythm: null,
    a4: 442,
    beat: -1,
    countInBeats: COUNT_IN_BEATS,
    beatsPerMeasure: 4,
    pickupBeats: 0,
    partial: false,
    recordingLeadMs: null,
  });
  const notesRef = useRef<LiveNoteState[]>([]);

  const sync = useCallback((patch: Partial<LiveScoreState>) => {
    setState((s) => ({ ...s, ...patch }));
  }, []);

  // The i18n live translator re-walks the DOM on every mutation, and a graded run
  // mutates it every frame — tell it to pause for the run. A window event, not an
  // import, so the karaoke and ui-theme changes merge independently (see i18n.ts).
  const grading = state.phase === "countin" || state.phase === "playing";
  useEffect(() => {
    if (!grading) return;
    window.dispatchEvent(new CustomEvent("tentacle:live-grading", { detail: true }));
    return () => {
      window.dispatchEvent(new CustomEvent("tentacle:live-grading", { detail: false }));
    };
  }, [grading]);

  // Per-reading cents go to the dedicated readout store (setLiveCents), NOT
  // React state — readings arrive ~47×/sec and must not re-render the play view.
  // Each reading is stamped with its position on the grading clock (same formula
  // as `tick`) so finalizeNote can turn boundary carryover into a timing offset.
  const onReading = useCallback((r: NoteReading | null) => {
    if (!r || targetHzRef.current <= 0) return;
    const cents = centsToTarget(r.hz, targetHzRef.current);
    const elapsedMs =
      performance.now() -
      pieceStartPerfRef.current -
      outputDelayMs(accRef.current) -
      latencyMsRef.current -
      pipeMsRef.current;
    bufRef.current.push({ cents, beat: elapsedMs / beatMsRef.current });
  }, []);

  // Every raw hop (even sub-gate scratch/silence) goes to the take-long frame
  // log on the same grading clock — the onset pass needs the attack's rms rise
  // and the quiet gaps that onReading never sees. Only once beat 0 is anchored
  // (accRef set): before that the clock has no meaning.
  const onFrame = useCallback((f: PitchFrame) => {
    if (!timelineRef.current || !accRef.current) return;
    const log = frameLogRef.current;
    if (log.length >= 50000) return; // safety cap (~18 min)
    const elapsedMs =
      performance.now() -
      pieceStartPerfRef.current -
      outputDelayMs(accRef.current) -
      latencyMsRef.current -
      pipeMsRef.current;
    const beat = elapsedMs / beatMsRef.current;
    log.push({
      beat,
      hz: f.hz,
      clarity: f.clarity,
      rms: f.rms,
      voiced: f.voiced,
    });

    // Double stop: read BOTH voices from this window's spectrum (score-informed —
    // we know the expected pitches) and bank a per-voice cents reading. The
    // monophonic detector above only ever tracks the lowest voice; this is the
    // sole path that grades the upper voice. Runs only while a double stop is the
    // active note (chordTargetsRef non-empty), so single notes pay nothing.
    const targets = chordTargetsRef.current;
    if (targets.length >= 2 && f.samples) {
      if (chordBufsRef.current.length !== targets.length) {
        chordBufsRef.current = targets.map(() => []);
      }
      const voiceCents = chordVoiceCents(analyzeChord(f.samples, f.sampleRate, targets), targets);
      for (let v = 0; v < voiceCents.length; v++) {
        const c = voiceCents[v];
        if (c != null) chordBufsRef.current[v].push({ cents: c, beat });
      }
    }
  }, []);

  const pitch = usePitch({ onReading, onFrame, record: true });

  // Both sources on a device, on purpose — the same pair usePitch and the studio shield
  // watch: `visibilitychange` is what the webview reports and `appStateChange` is
  // willResignActive, and which arrives first, or at all, depends on how the app was
  // left. Only the leaving matters here; the flag is read and cleared by the next frame.
  useEffect(() => {
    const left = () => {
      hiddenSinceFrameRef.current = true;
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => {
          if (!isActive) left();
        })
      : null;
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
    };
  }, []);
  a4Ref.current = pitch.a4;
  const pipeMsRef = useRef(0);
  pipeMsRef.current = pitch.pipelineDelayMs;
  const stopPitch = pitch.stop;

  // Tear everything down if this view simply goes away. The in-screen Reset /
  // Stop & analyze buttons call stop()/finish(), but navigating back (the app
  // bar's Back arrow pops the whole play view) just unmounts us — and without
  // this the accompaniment's AudioContext keeps clicking the metronome after
  // the screen is gone. usePitch already releases the mic on its own unmount;
  // here we kill the RAF loop and dispose the accompaniment. No setState — the
  // component is leaving. `stopPitch` is a stable useCallback, so this runs only
  // on unmount.
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      targetHzRef.current = 0;
      timelineRef.current = null;
      stopPitch();
      accRef.current?.dispose();
      accRef.current = null;
    };
  }, [stopPitch]);

  // Overlay double-stop grading onto a just-finalized note. Each voice is graded
  // from its own per-hop cents buffer (see onFrame): the anchor on DRIFT from concert
  // pitch with a looser band + expressive leniency, upper voices on the JUST interval
  // with the tight band — mirroring the server's score_chord so live agrees with the
  // deep report. The parent grade becomes the weakest voice that counts and the parent
  // cents the anchor's, so every existing single-grade consumer is unaffected; `voices`
  // just ADDS the breakdown. A voice the reader can't resolve because it's masked by a
  // lower voice's harmonic (octave/unison) is shown "missing" but left OUT of the parent
  // (not the player's fault); a non-masked absent voice counts as missing (penalised).
  // No-op for single notes; if nothing resolved, the monophonic grade already written
  // stands. Reads and then clears the per-voice buffers.
  const applyChordGrade = useCallback((i: number) => {
    const bufs = chordBufsRef.current;
    chordBufsRef.current = [];
    const tl = timelineRef.current;
    if (!tl) return;
    const cur = tl.notes[i];
    const targets = cur?.chordHzs440;
    if (!cur || cur.isRest || !targets || targets.length < 2 || bufs.length < targets.length) return;

    const tight = bandsRef.current;
    const drift = driftBands(tight);
    const expressive = expressiveRef.current;
    const voices: LiveVoice[] = bufs.map((buf, v) => {
      const s = summarizeCents(buf.map((f) => f.cents));
      if (s === null) return { grade: "missing", cents: null };
      const grade =
        v === 0
          ? gradeCents(s.center, targetHzFor(cur, a4Ref.current), expressive, cur.expressiveBonus ?? 0, drift)
          : gradeCents(s.center, undefined, false, 0, tight);
      return { grade, cents: s.center };
    });

    // Parent = weakest voice that counts. A masked-and-unheard voice is dropped (we
    // couldn't measure it); everything else (heard, or genuinely absent) counts.
    const counted = voices.filter((vv, v) => vv.cents != null || !isMasked(targets, v));
    if (counted.length === 0) return; // all voices masked → keep the monophonic grade
    const parentGrade = counted.reduce<LiveGrade>(
      (worst, vv) => (LIVE_GRADE_RANK[vv.grade as string] > LIVE_GRADE_RANK[worst as string] ? vv.grade : worst),
      counted[0].grade,
    );
    notesRef.current[i] = {
      ...notesRef.current[i],
      grade: parentGrade,
      cents: voices.find((vv) => vv.cents != null)?.cents ?? notesRef.current[i].cents,
      voices,
    };
  }, []);

  const finalizeNote = useCallback((i: number) => {
    const tl = timelineRef.current;
    if (!tl || i < 0 || i >= notesRef.current.length) return;
    const windowFrames = bufRef.current;
    bufRef.current = [];
    const cur = tl.notes[i];
    if (cur.isRest) {
      notesRef.current[i] = {
        ...notesRef.current[i], grade: "rest", cents: null, extentCents: null, timingMs: null,
      };
      return;
    }
    const a4 = a4Ref.current;
    const targetHz = targetHzFor(cur, a4);
    const beatMs = beatMsRef.current;

    // Frames land in this window purely by the clock, so an off-beat player's
    // neighbouring notes bleed in: a dragged PREVIOUS note fills the head, a
    // rushed take on the NEXT note fills the tail. Graded blind that reads as a
    // huge flat/sharp error; peel those runs off (they sit at the neighbour's
    // interval) and grade intonation on the pitch actually aimed at this note,
    // reporting the offset as timing instead.
    const pi = prevPitchedIndex(tl, i);
    const ni = nextPitchedIndex(tl, i);
    const prevInterval = pi >= 0 ? centsToTarget(targetHzFor(tl.notes[pi], a4), targetHz) : null;
    const nextInterval = ni >= 0 ? centsToTarget(targetHzFor(tl.notes[ni], a4), targetHz) : null;
    const { head, core, tail } = splitAtBoundaries(windowFrames, prevInterval, nextInterval);

    // A dragged note can miss its window entirely — its sound is this window's
    // head. Credit it back: grade the previous note on those frames (rebased to
    // its own target) and stamp how late it landed, instead of leaving it
    // "missing" next to a wrongly-red current note.
    if (head.length > 0 && pi >= 0 && notesRef.current[pi]?.grade === "missing") {
      const prevNote = tl.notes[pi];
      const prevHz = targetHzFor(prevNote, a4);
      const s = summarizeCents(head.map((f) => rebaseCents(f.cents, targetHz, prevHz)));
      if (s !== null) {
        notesRef.current[pi] = {
          ...notesRef.current[pi],
          grade: gradeCents(s.center, prevHz, expressiveRef.current, prevNote.expressiveBonus ?? 0, bandsRef.current),
          cents: s.center,
          extentCents: s.extentCents,
          timingMs: Math.round((head[0].beat - prevNote.beatStart) * beatMs),
        };
        steadyRef.current[pi] = s.steadinessCents;
      }
    }

    // This note's evidence: frames banked from the previous window (it came in
    // early) ahead of its own settled core. Consume the bank BEFORE re-banking
    // this window's tail below, which overwrites it.
    const seed = seedRef.current?.index === i ? seedRef.current.frames : [];
    if (seedRef.current && seedRef.current.index <= i) seedRef.current = null;

    // Rushing: the tail is already the next note — bank it (rebased) so that note
    // grades on it with an early onset rather than losing it.
    if (tail.length > 0 && ni >= 0) {
      const nextHz = targetHzFor(tl.notes[ni], a4);
      seedRef.current = {
        index: ni,
        frames: tail.map((f) => ({ cents: rebaseCents(f.cents, targetHz, nextHz), beat: f.beat })),
      };
    }
    const evidence = [...seed, ...core];
    const summary = summarizeCents(evidence.map((f) => f.cents));
    if (summary === null) {
      notesRef.current[i] = {
        ...notesRef.current[i], grade: "missing", cents: null, extentCents: null, timingMs: null,
      };
      applyChordGrade(i); // a double stop may still be readable from its spectrum
      return;
    }
    // Grade the vibrato CENTRE (trimmed median) — a wide but centred vibrato
    // shouldn't be marked out of tune. Extent/steadiness are kept for the readout.
    // Expressive mode forgives sharp leading/high notes via the per-note bonus.
    // Timing comes only from pitch evidence (carryover on either side of the
    // boundary pins the onset); a bare silent lead-in stays unmeasured — bow
    // attacks and the detector's confidence gate delay first frames anyway.
    const timingMs =
      seed.length > 0 || head.length > 0
        ? Math.round((evidence[0].beat - cur.beatStart) * beatMs) - CARRYOVER_LAG_MS
        : null;
    notesRef.current[i] = {
      ...notesRef.current[i],
      grade: gradeCents(summary.center, targetHz, expressiveRef.current, cur.expressiveBonus ?? 0, bandsRef.current),
      cents: summary.center,
      extentCents: summary.extentCents,
      timingMs,
    };
    steadyRef.current[i] = summary.steadinessCents;
    applyChordGrade(i); // overlay the double-stop grade (no-op for single notes)
  }, []);

  // Drop the run: no score, no "done" screen, back to where Play was pressed.
  // Declared here rather than beside the rest of the transport because `tick` calls
  // it too — a run whose page was frozen before a note was graded has nothing to show.
  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    timelineRef.current = null;
    targetHzRef.current = 0;
    seedRef.current = null;
    frameLogRef.current = [];
    doneTimelineRef.current = null;
    stopPitch();
    accRef.current?.dispose();
    accRef.current = null;
    sync({ phase: "idle", index: -1, countdown: 0, beat: -1, partial: false, rhythm: null });
  }, [stopPitch, sync]);

  // End the run and land on the "done" phase. `partial` is set by "Stop &
  // analyze": grade only the notes reached and leave the rest of the piece out
  // of the score (they stay ungraded rather than being marked missed).
  const finish = useCallback(
    (partial = false) => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      targetHzRef.current = 0;
      const tl = timelineRef.current;
      if (partial) {
        // Stopped mid-piece: bank the note in progress (the natural-end path in
        // `tick` finalizes it before calling finish, but a button press doesn't).
        finalizeNote(indexRef.current);
      } else {
        // Anything still ungraded at the end (the clock can jump clean past notes
        // during a main-thread stall) was missed — it must show and score as such.
        notesRef.current = notesRef.current.map((n) =>
          n.isRest || n.grade !== null ? n : { ...n, grade: "missing" as const },
        );
      }
      // Timing of record comes from the onset track: it reads the raw, ungated
      // hop stream and debiases each cue (onsets.CUE_DELAY_MS), so it measures
      // every played note — repeated notes, detached bows, entries after rests —
      // on a clock that agrees with the metronome. Boundary carryover only fills
      // what it couldn't see: that path reads the gated, smoothed contour and so
      // lands ~90 ms late (CARRYOVER_LAG_MS), and letting it WIN — which it used
      // to, being written first — put that lag straight into the rhythm score of
      // every legato take (the `ontime` bundle: 76 instead of 95).
      if (tl) {
        // What this take's own count-in clicks say about this device's clock —
        // the one correction the fixed per-cue constants can't make, because it
        // is per route (Bluetooth, headphones) and per calibration.
        const clockMs = clockCorrectionMs(
          measureClickOffsetMs(frameLogRef.current, countInBeatsRef.current, beatMsRef.current),
        );
        const timings = matchOnsetTimings(
          tl,
          a4Ref.current,
          detectOnsets(frameLogRef.current),
          clockMs,
        );
        notesRef.current = notesRef.current.map((n, i) => {
          const played =
            !n.isRest && n.grade !== null && n.grade !== "missing" && n.grade !== "rest";
          if (!played || timings[i] == null) return n;
          return { ...n, timingMs: timings[i] };
        });
      }
      // The parts as well as the fused number: the report shows WHICH of the
      // three moved, which the fused number (equal-weighted, completeness-scaled)
      // can never say.
      const parts = tl
        ? liveParts(notesRef.current, tl, a4Ref.current, expressiveRef.current, partial)
        : null;
      const overall = parts ? parts.overall : 0;
      const tone = computeTone(notesRef.current, steadyRef.current);
      // Withhold the rhythm verdict when too few played notes were tracked to
      // trust it — a pianissimo take whose attacks fall under the onset floor
      // shouldn't be told it "rushed" from the one note that happened to register.
      const playedCount = notesRef.current.filter(
        (n) => !n.isRest && n.grade !== null && n.grade !== "missing" && n.grade !== "rest",
      ).length;
      const rhythm = summarizeTimingCovered(
        notesRef.current.map((n) => n.timingMs),
        tl?.notes.map((n) => n.beatStart),
        playedCount,
      );
      // Keep the frame log + timeline: the done screen's "Save rhythm data"
      // export reads them. Both reset on the next start()/stop().
      doneTimelineRef.current = tl;
      timelineRef.current = null;
      stopPitch();
      accRef.current?.dispose();
      accRef.current = null;
      sync({
        phase: "done", overall, parts, tone, rhythm, notes: [...notesRef.current], partial,
        recordingLeadMs: recordingLeadMsRef.current,
      });
    },
    [finalizeNote, stopPitch, sync],
  );

  const tick = useCallback(() => {
    const tl = timelineRef.current;
    if (!tl) return;
    // How long since the last frame? Frames stop while the app is backgrounded but the
    // clock below does not, so a gap here is time this run never saw — and grading it
    // as if the player had played through it is what turned an interrupted take into a
    // finished one, missing notes and all (see runStall.ts).
    const framePerf = performance.now();
    const gapMs = framePerf - lastFrameRef.current;
    lastFrameRef.current = framePerf;
    const hidden = hiddenSinceFrameRef.current;
    hiddenSinceFrameRef.current = false;
    const stall = stallVerdict(gapMs, indexRef.current, hidden);
    if (stall !== "run") {
      if (stall === "abandon") stop();
      else finish(true); // keep what was actually played, exactly as "Stop & analyze" does
      return;
    }
    const beatMs = beatMsRef.current;
    // Two clocks off one anchor. HEARD: the accompaniment reaches the ear an
    // output-latency after it's scheduled (150-250 ms on Bluetooth) — this one
    // drives the count-in display, so the digit flips WITH the audible click.
    // GRADING: the player's response then takes the measured mic-capture delay
    // + the pitch pipeline's window/smoothing lag to reach us — readings are
    // graded against the note that was sounding back then. Driving the digits
    // off the grading clock (as before) made every flip trail its click by the
    // whole mic+pipeline lag.
    const heardMs =
      performance.now() - pieceStartPerfRef.current - outputDelayMs(accRef.current);
    const elapsedMs = heardMs - latencyMsRef.current - pipeMsRef.current;

    // Drive the on-screen metronome: the click index from the top of the
    // count-in (clicks 0..countIn-1 are the count-in, countIn is the downbeat).
    // Pushed only when it changes — once per beat, never 60×/sec.
    const click = clickIndex(heardMs / beatMs, countInBeatsRef.current);
    if (click !== beatRef.current) {
      beatRef.current = click;
      sync({ beat: click });
    }

    if (heardMs < 0) {
      // The 0.15 s scheduling lead pushes this past the count-in length for an
      // instant — clamp so the count never flashes an extra beat. Ceil the count-in
      // length too: a pickup makes it fractional (e.g. 3.5 beats), and the digit
      // must read as a whole number of clicks. Only push state when the displayed
      // digit actually changes — not 60×/sec.
      const beatsLeft = Math.min(Math.ceil(countInBeatsRef.current), Math.ceil(-heardMs / beatMs));
      if (countdownRef.current !== beatsLeft) {
        countdownRef.current = beatsLeft;
        sync({ phase: "countin", countdown: beatsLeft });
      }
      rafRef.current = requestAnimationFrame(tick);
      return;
    }

    // The player plays what they HEAR — advance the displayed note (big name,
    // chip highlight, notation cursor) on the heard clock. The grading pointer
    // below runs behind it by the mic+pipeline lag; driving the display off
    // that (as before) made every note switch visibly trail the beat.
    const heardBeats = heardMs / beatMs;
    const shown = displayIndexRef.current;
    let d = shown;
    while (d + 1 < tl.notes.length && tl.notes[d + 1].beatStart <= heardBeats) d++;
    if (d !== shown || !playingSyncedRef.current) {
      playingSyncedRef.current = true;
      displayIndexRef.current = d;
      sync({ phase: "playing", index: d, countdown: 0 });
    }

    if (elapsedMs < 0) {
      // Audibly past the downbeat, but the player's first response can't have
      // reached us yet — nothing gradable.
      rafRef.current = requestAnimationFrame(tick);
      return;
    }

    const elapsedBeats = elapsedMs / beatMs;
    if (elapsedBeats >= tl.totalBeats) {
      finalizeNote(indexRef.current);
      finish();
      return;
    }

    // Advance the grading pointer to the latest note that has already started
    // (in response time).
    const prev = indexRef.current;
    let i = prev;
    while (i + 1 < tl.notes.length && tl.notes[i + 1].beatStart <= elapsedBeats) i++;
    if (i !== prev) {
      // Finalize the note we were on (with its readings), then any notes the
      // clock jumped clean over (their buffer is empty by then, so they grade
      // missing/rest) — a stalled frame must not leave notes ungraded forever.
      for (let j = prev; j < i; j++) finalizeNote(j);
      indexRef.current = i;
      if (i >= 0 && !tl.notes[i].isRest) {
        notesRef.current[i] = { ...notesRef.current[i], grade: null };
      }
      sync({ notes: [...notesRef.current] });
    }

    // Only grade while we're *inside* the current note's window (not a trailing gap).
    const cur = i >= 0 ? tl.notes[i] : null;
    const within = cur != null && elapsedBeats < cur.beatStart + cur.durationBeats;
    targetHzRef.current = within && cur && !cur.isRest ? targetHzFor(cur, a4Ref.current) : 0;
    // Expose both expected pitches while a double stop is the active note, so onFrame
    // reads the second voice; empty for rests/single notes (keeps the mono path).
    chordTargetsRef.current =
      within && cur && !cur.isRest && cur.chordHzs440 != null && cur.chordHzs440.length >= 2
        ? soundingHzsFor(cur, a4Ref.current)
        : [];

    rafRef.current = requestAnimationFrame(tick);
  }, [finalizeNote, finish, stop, sync]);

  const start = useCallback(
    async (
      timeline: PlayTimeline,
      opts?: {
        accompaniment?: AccompanimentOptions;
        accompanimentParts?: PlayTimeline | null;
        expressive?: boolean;
      },
    ) => {
      // Every graded run is practice: if no studio session is open, quietly
      // start an ambient one so this take counts toward the practice clock —
      // no trip through the studio door first. No-op mid-session, and when
      // "Automatic practice sessions" is switched off in Settings.
      useStudioSession.getState().ensureAmbient();
      timelineRef.current = timeline;
      expressiveRef.current = opts?.expressive ?? false;
      beatMsRef.current = 60000 / timeline.bpm;
      // Count the player in for one bar so the click matches the time signature
      // (4 beats in 4/4, 3 in 3/4) — minus any pickup, which is itself part of
      // that bar, so the player comes in on the pickup (see countInBeatsFor).
      const countInBeats = countInBeatsFor(timeline);
      countInBeatsRef.current = countInBeats;
      indexRef.current = -1;
      displayIndexRef.current = -1;
      playingSyncedRef.current = false;
      countdownRef.current = -1;
      beatRef.current = -1;
      targetHzRef.current = 0;
      bufRef.current = [];
      chordTargetsRef.current = [];
      chordBufsRef.current = [];
      seedRef.current = null;
      frameLogRef.current = [];
      doneTimelineRef.current = null;
      steadyRef.current = [];
      recordingLeadMsRef.current = null;
      notesRef.current = timeline.notes.map((n) => ({
        note: n.display,
        isRest: n.isRest,
        grade: null,
        cents: null,
        extentCents: null,
        timingMs: null,
      }));
      setState({
        phase: "countin",
        countdown: Math.ceil(countInBeats), // whole clicks (a pickup makes it fractional)
        index: -1,
        notes: [...notesRef.current],
        overall: null,
        parts: null,
        tone: null,
        rhythm: null,
        a4: pitch.a4,
        beat: -1,
        countInBeats,
        beatsPerMeasure: timeline.beatsPerMeasure || 4,
        pickupBeats: timeline.pickupBeats || 0,
        partial: false,
        recordingLeadMs: null,
      });

      let ctx: AudioContext | null = null;
      try {
        // Create the accompaniment's context NOW, synchronously inside the user's
        // tap: mobile browsers only let a context make sound when it was
        // created/resumed during a gesture, and the mic-permission await below
        // consumes the gesture — created any later it stays suspended and the
        // whole metronome plays late (badly so on phones). Inside the try because
        // the constructor itself throws once the tab is at its AudioContext limit,
        // and that escaped the `void live.start(...)` callers as a rejected promise:
        // the phase stayed on "countin" forever with no way out but Reset.
        ctx = new AudioContext();
        void ctx.resume();

        const micLive = await pitch.start();
        // Stopped while the mic was opening (Reset, or Reset then Play): the run that owns
        // `timelineRef` now is not this one — the mic is its, or stop() already released
        // it. A superseded run must not touch pitch or the phase from here on.
        if (timelineRef.current !== timeline) {
          void ctx.close();
          return;
        }
        // The mic did not come up (denied, failed): a run that counts in over a dead mic
        // hears silence, grades every note missing and logs a 0 into history. Abort.
        if (!micLive) throw new Error("microphone did not start");

        // The grading clock subtracts the mic's capture latency, and that number is
        // PER ROUTE (AirPods and the speaker differ by 100+ ms). Resolve the active
        // route's profile now rather than trusting whatever was persisted last — the
        // stage never mounts the settings bar that used to do this, so a route switch
        // between calibrating and playing shifted every note window (see useLatency).
        latencyMsRef.current = await latencyForRun();

      // Defense-in-depth headphone gate. The settings UI already blocks the guide
      // when it knows we're on the speaker, but re-check the live route here, at the
      // last moment before any sound is scheduled: this also catches headphones
      // unplugged after the guide/accompaniment was enabled, and any path that
      // bypassed the UI gate. Neither the melody guide NOR the multi-part
      // accompaniment may play through the speaker during grading — the mic would
      // hear the in-tune backing and grade every note green. (iOS only;
      // detectAudioRoute resolves null elsewhere, leaving the chosen options as-is.)
        let options = opts?.accompaniment ?? DEFAULT_ACCOMPANIMENT;
        if (options.melody || options.accompaniment) {
          const route = await detectAudioRoute();
          if (route && !route.external) options = { ...options, melody: false, accompaniment: false };
        }

      // The accompaniment owns the master clock: it schedules the count-in +
      // metronome (and any melody guide / multi-part accompaniment) on one
      // AudioContext and hands back the performance.now() time of beat 0, which the
      // scorer anchors to.
        const acc = await startAccompaniment(timeline, {
          bpm: timeline.bpm,
          a4: pitch.a4,
          countInBeats,
          options,
          ctx,
          accompaniment: opts?.accompanimentParts ?? null,
        });
        // Stopped while we awaited (mic prompt, context resume)? Don't start a
        // zombie metronome for a run that no longer exists — and release the mic
        // pitch.start() opened above, which would otherwise stay live (recording
        // indicator + battery drain) until a later run replaces it.
        if (timelineRef.current !== timeline) {
          acc.dispose(); // closes ctx as well — a second close() here only rejects
          // NOT stopPitch(): the stop() that replaced us already released the mic this run
          // opened, and if a new run has started since, the live mic is THAT run's — stopping
          // it here is what left a Reset+Play retry counting in over silence.
          return;
        }
        accRef.current = acc;
        pieceStartPerfRef.current = acc.beatZeroPerf;
        // How far into the recording the piece's beat 0 lands: the count-in (one bar)
        // plus the recorder's start lead. Sent to the server so the deep report skips
        // it — without this it grades the score grid against the count-in (see
        // useLiveScore docs / liveReport). null when the take wasn't recorded.
        const recStart = pitch.getRecordStartPerf();
        recordingLeadMsRef.current =
          recStart != null ? Math.max(0, Math.round(acc.beatZeroPerf - recStart)) : null;

        // The frame-gap watch starts counting from here, not from zero — otherwise the
        // run's very first frame would read as an hours-long stall and drop the take.
        lastFrameRef.current = performance.now();
        hiddenSinceFrameRef.current = false;
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        // Any of the awaits above can reject (mic denied, route probe, context resume).
        // Callers do `void live.start(...)`, so without this the phase stayed on "countin"
        // forever with the mic ALREADY OPEN and no rAF running — a frozen count-in that
        // only Reset escaped. Release everything and go back to idle.
        void ctx?.close();
        // …unless this run was superseded mid-await: the newer run owns the mic and the
        // phase, and releasing either here would tear down ITS run instead.
        if (timelineRef.current !== timeline) return;
        stopPitch();
        sync({ phase: "idle", index: -1, countdown: 0, beat: -1, partial: false, rhythm: null });
      }
    },
    [pitch, tick, stopPitch, sync],
  );

  // Stop here and score what was played so far. Only meaningful once the piece
  // is under way (something has been graded); a no-op during the count-in.
  const finishHere = useCallback(() => {
    if (timelineRef.current === null || indexRef.current < 0) return;
    finish(true);
  }, [finish]);

  // Serialize the finished take for offline detector tuning: the raw frame log
  // is detectOnsets' exact input, so eval/rhythm can replay this take under any
  // constants without re-recording. Values are rounded to keep the file small
  // (~50 bytes/frame → a 2-minute take ≈ 300 KB).
  const rhythmBundle = useCallback((): string | null => {
    const tl = doneTimelineRef.current;
    if (!tl || frameLogRef.current.length === 0) return null;
    const r = (x: number, p: number) => Math.round(x * p) / p;
    return JSON.stringify({
      v: 1,
      kind: "tentacle-rhythm-bundle",
      title: tl.title,
      bpm: tl.bpm,
      a4: a4Ref.current,
      latencyMs: latencyMsRef.current,
      pipelineMs: pipeMsRef.current,
      // What the take's own count-in clicks said about this device's clock —
      // null when the mic never heard them (headphones / echo cancellation).
      clickOffsetMs: measureClickOffsetMs(
        frameLogRef.current,
        countInBeatsRef.current,
        beatMsRef.current,
      ),
      beatsPerMeasure: tl.beatsPerMeasure,
      timeline: tl.notes.map((n) => ({
        name: n.name,
        display: n.display,
        beatStart: n.beatStart,
        durationBeats: n.durationBeats,
        isRest: n.isRest,
        ...(n.targetHz440 != null ? { targetHz440: n.targetHz440 } : {}),
      })),
      notes: notesRef.current.map((n) => ({
        note: n.note,
        grade: n.grade,
        cents: n.cents,
        timingMs: n.timingMs ?? null,
      })),
      frames: frameLogRef.current.map((f) => [
        r(f.beat, 1e4),
        r(f.hz, 10),
        r(f.clarity, 1e3),
        r(f.rms, 1e5),
        f.voiced ? 1 : 0,
      ]),
    });
  }, []);

  return {
    ...state,
    a4: pitch.a4,
    status: pitch.status,
    error: pitch.error,
    recordingUrl: pitch.recordingUrl,
    setA4: pitch.setA4,
    start,
    stop,
    finishHere,
    rhythmBundle,
  };
}
