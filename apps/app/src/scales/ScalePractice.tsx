import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type PerformanceReport } from "../api/client.ts";
import { recordAnalyzedTake } from "../api/student.ts";
import { useLiveScore } from "../live/useLiveScore.ts";
import { useWakeLock } from "../live/useWakeLock.ts";
import { countInBeatsFor, exerciseToTimeline } from "../live/timeline.ts";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { LivePlayView } from "../live/LivePlayView.tsx";
import { PerformStage } from "../live/PerformStage.tsx";
import { LiveSettingsBar, useLiveSettings } from "../live/LiveSettings.tsx";
import { TapTempo } from "../components/TapTempo.tsx";
import { InfoButton } from "../components/InfoButton.tsx";
import { ChevronRightIcon } from "../ui/icons.tsx";
import {
  DEFAULT_SCALE_TYPE,
  FAMILY_OPTIONS,
  INTERVAL_OPTIONS,
  SHIFT_OPTIONS,
  baseTypeLabel,
  defaultPedal,
  defaultTypeFor,
  typeOptionsFor,
} from "./options.ts";
import {
  INSTRUMENTS,
  ROOTS,
  instrumentById,
  keyFifths,
  playableStartOctaves,
  rootByName,
  scaleTypeById,
  type ScaleDirection,
} from "./scales.ts";
import {
  buildExercise,
  exerciseLabel,
  exerciseSpecKey,
  hasDirection,
  isPolyphonic,
  type DoubleStopInterval,
  type ExerciseFamily,
  type ExerciseParams,
  type ShiftPattern,
} from "./exercises.ts";
import { exerciseToMusicXml } from "./scaleMusicXml.ts";
import {
  sheetId,
  sheetSummary,
  sheetToTimeline,
  sheetXml,
  type FundamentalsSheet,
} from "./sheet.ts";
import { exerciseMeasures, scaleEngravingUnits } from "./scaleEngraving.ts";
import { PracticePlan } from "../scoring/PracticePlan.tsx";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import { RecordingPlayer } from "../components/RecordingPlayer.tsx";
import { countGrades, runId, slimNotes } from "../state/history.ts";
import { scaleTakeRecord, takeContext, type TakeSnapshot } from "./scaleTake.ts";
import { useHistory } from "../state/useHistory.ts";
import { improvement } from "../scoring/improvement.ts";
import { currentGraderStamp } from "../state/useSkillLevel.ts";
import { ROUTINE_CLEAR, ROUTINES, routineProgress, stepKey, stepTitle } from "./routines.ts";
import { A4_OPTIONS, useA4 } from "../state/useA4.ts";
import { instrumentSpec, useInstrument } from "../state/useInstrument.ts";
import { Select } from "../ui/Select.tsx";
import {
  isSaved,
  setupId,
  setupLabel,
  setupSummary,
  useScaleSetups,
  type ScaleSetup,
} from "./setups.ts";

// OSMD is heavy — lazy-load it (shared chunk with the OMR/library viewers).
// AnnotatedScore must be lazy too: ONE static import of OSMD anywhere on the
// eager path hoists the whole ~1 MB into the main bundle, defeating all four
// lazy boundaries.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);
const AnnotatedScore = lazy(() =>
  import("../scoring/AnnotatedScore.tsx").then((m) => ({ default: m.AnnotatedScore })),
);
const MIN_BPM = 40;
const MAX_BPM = 208;

type Mode = "live" | "audio";

/**
 * Scales practice (the dedicated scale section): pick any root + mode/scale type,
 * see the notation rendered in front, set the tempo, then either play it live for
 * real-time note-by-note feedback or record a take for the server grader. Built on
 * the same timeline scorer as the library play-along.
 */
/**
 * Optional preset that drives a specific exercise — used by the cold-start
 * diagnostic probes (see onboarding). It pre-selects the scale, tags each recorded
 * take with `metadata.diagnostic_probe` (so completion can be tracked), and fires
 * `onGraded` once a take is scored so a caller can advance to the next probe. Absent
 * = the normal interactive scale screen, unchanged.
 */
export interface ScalePreset {
  family?: ExerciseFamily;
  rootName?: string;
  typeId?: string;
  interval?: DoubleStopInterval;
  /** Absent = use the player's own instrument register (see the startOctave state
   *  below). The placement deliberately omits it so a cellist isn't handed a
   *  violin-register scale. */
  startOctave?: number;
  octaves?: number;
  direction?: ScaleDirection;
  bpm?: number;
  shiftPattern?: ShiftPattern;
  pedalMidi?: number;
  /** `pulse` only — how many beats the drill runs for. */
  beats?: number;
  /** `foundation` only — how many scale degrees from the tonic are in play, and
   *  (optionally) the degree order that turns them into a tune. Preset-only by
   *  design: the floor is handed to a beginner ready to play, so neither reaches
   *  FAMILY_OPTIONS or the set-up dropdowns. */
  span?: number;
  pattern?: number[];
  /**
   * Play a saved fundamentals SHEET rather than a configured exercise — how the
   * library reader's Play along lands here (a generated sheet is a library document;
   * performing one is still this screen's job, because this is where the count-in,
   * the live scorer and the grader already live).
   *
   * A sheet supersedes the exercise controls entirely: it supplies the notation, the
   * timeline and the graded MusicXML, and may be several exercises long, which no
   * single set of dropdowns can describe. The set-up panel is hidden while one is
   * loaded — same rule as a foundation rung, for the same reason: the player asked
   * for THIS document, not for a form.
   */
  sheet?: FundamentalsSheet;
  tag?: string;
  /** Which attempt at this probe this is (1-based). Recorded on the take that's
   *  kept, so "needed three goes at the pulse drill" survives as signal. */
  attempt?: number;
  onGraded?: () => void;
  /**
   * Take custody of a graded take instead of sending it. `commit` is what
   * actually posts it to the student model, so a caller that sets this decides
   * WHEN — or whether at all. That's what lets the skill check hold a take until
   * the player keeps it, dropping retried attempts outright rather than averaging
   * them in (a second take of one probe folds at ~50% and still raises the model's
   * confidence; the very first take has no prior at all and lands as the level
   * verbatim, so a fumble would stick).
   *
   * A caller that takes custody also owns advancing — `onGraded` is NOT fired.
   * Absent (including every non-diagnostic caller) = commit immediately, then
   * `onGraded`, exactly as before.
   */
  holdTake?: (commit: () => void) => void;
}

export function ScalePractice({
  onStarted,
  preset,
}: { onStarted?: () => void; preset?: ScalePreset } = {}) {
  // Default the instrument + starting root to the player's app-wide choice, so a
  // cellist lands on cello-register C major, not violin A major.
  const defaultInstrument = useInstrument.getState().instrument;
  // Where every control starts, in precedence order: an explicit preset (the
  // cold-start diagnostic drives each knob) → the setup the section was last
  // left on → the instrument's own defaults. The middle one matters because this
  // screen unmounts on every tab switch (App.tsx renders one tab), so without it
  // a player who steps out to the tuner comes back to A major, one octave, 80 —
  // and re-enters the whole set-up. See scales/setups.ts.
  const restored = preset ? null : useScaleSetups.getState().last;
  const [rootName, setRootName] = useState(
    preset?.rootName ?? restored?.rootName ?? defaultInstrument.defaultRoot,
  );
  const [family, setFamily] = useState<ExerciseFamily>(
    preset?.family ?? restored?.family ?? "scales",
  );
  const [typeId, setTypeId] = useState(preset?.typeId ?? restored?.typeId ?? DEFAULT_SCALE_TYPE);
  // Family-specific parameters (read only by the family that uses them).
  const [interval, setInterval] = useState<DoubleStopInterval>(
    preset?.interval ?? restored?.interval ?? "thirds",
  );
  const [shiftPattern, setShiftPattern] = useState<ShiftPattern>(
    preset?.shiftPattern ?? restored?.shiftPattern ?? "shiftReturn",
  );
  const [pedalMidi, setPedalMidi] = useState<number | null>(
    preset?.pedalMidi ?? restored?.pedalMidi ?? null,
  );
  // String, not InstrumentId — the scale picker also offers "any range".
  const [instrumentId, setInstrumentId] = useState<string>(
    restored?.instrumentId ?? defaultInstrument.id,
  );
  // Start in the instrument's own register: the octave of the open string the
  // default root sits on (violin A→4, viola C→3, cello C→2, bass G→2), so a
  // cellist's first C major starts on the open C2, not a violin-register C4.
  const [startOctave, setStartOctave] = useState(() => {
    if (preset?.startOctave != null) return preset.startOctave;
    if (restored) return restored.startOctave;
    const open = defaultInstrument.strings.find((s) =>
      s.name.startsWith(defaultInstrument.defaultRoot),
    );
    return open ? Math.floor(open.midi / 12) - 1 : 4;
  });
  const [octaves, setOctaves] = useState(preset?.octaves ?? restored?.octaves ?? 1);
  const [direction, setDirection] = useState<ScaleDirection>(
    preset?.direction ?? restored?.direction ?? "up",
  );
  const [bpm, setBpm] = useState(preset?.bpm ?? restored?.bpm ?? 80);
  // Shared persisted A4 (state/useA4) — the same reference every surface uses.
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  const [mode, setMode] = useState<Mode>("live");
  const [expressive, setExpressive] = useState(restored?.expressive ?? false);
  const [advanced, setAdvanced] = useState(false);
  // The set-up controls live behind a disclosure: what you play changes far less
  // often than how fast you play it, so the default screen is the summary, the
  // saved set-ups, the tempo and Play. Open on a genuinely first visit — nothing
  // saved and nothing to restore — so the controls are still discoverable.
  const [setupOpen, setSetupOpen] = useState(
    () => !preset && !restored && useScaleSetups.getState().favorites.length === 0,
  );
  // Guided routine (7.8): a picked routine renders step chips; progress derives
  // live from practice history, so clearing a step ticks it everywhere.
  const runs = useHistory((s) => s.runs);
  const [routineId, setRoutineId] = useState("");
  const routine = ROUTINES.find((r) => r.id === routineId) ?? null;
  const progress = routine ? routineProgress(routine, runs) : null;

  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // Deep server report on the finished LIVE take ("Get full report"). Same server
  // engine the upload path uses, but driven by the recorded live take — so a player
  // who practiced live can still get tendency/vibrato/weakest-notes + an annotated
  // sheet without re-recording. Separate from `report` (the upload-mode report).
  const [fullReport, setFullReport] = useState<PerformanceReport | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  /** Is the full-screen sheet (`PerformStage`) showing? A scale is played on it, not on this page. */
  const [stageOpen, setStageOpen] = useState(false);
  // Recording-playback position in beats, to drive the annotated-sheet cursor as
  // you hear your live take back. null = not playing.
  const [playbackBeat, setPlaybackBeat] = useState<number | null>(null);
  // Object URL of the uploaded recording, so you can hear your take back. (The
  // live take is recorded separately by the scorer and exposed as live.recordingUrl.)
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  // Playback line on the notation + tap/drag-to-seek (starts the preview there).
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Keep one uploaded-recording object URL alive at a time; revoke the previous
  // on replace, and on unmount.
  const setUploadRecording = useCallback((url: string | null) => {
    setUploadUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
  }, []);
  useEffect(() => () => setUploadRecording(null), [setUploadRecording]);

  const live = useLiveScore();
  const settings = useLiveSettings();
  const active = live.phase === "countin" || live.phase === "playing";

  // Report a genuine start so a practice "Scales" step checks itself off — when
  // the player actually plays live (count-in begins) or scores a recording, not
  // merely by opening this screen.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (active || report) onStartedRef.current?.();
  }, [active, report]);
  // Hands are on the instrument — don't let the screen lock mid-scale (also
  // held during the Listen preview, which the player follows on the notation).
  useWakeLock(active || previewing);

  const root = rootByName(rootName);
  const type = scaleTypeById(typeId);
  const instrument = instrumentById(instrumentId);
  // Open strings of the chosen instrument (falls back to violin for "any range") —
  // the pedal options for string crossing.
  const strings = useMemo(() => instrumentSpec(instrumentId).strings, [instrumentId]);
  // The chosen pedal string, kept valid: fall back to a musical default whenever the
  // stored midi isn't one of this instrument's open strings.
  const pedal =
    pedalMidi != null && strings.some((s) => s.midi === pedalMidi)
      ? pedalMidi
      : defaultPedal(strings, root);

  // Switching family keeps the current base type if the new family still offers it,
  // else resets to that family's default.
  const changeFamily = useCallback((f: ExerciseFamily) => {
    setFamily(f);
    const opts = typeOptionsFor(f);
    setTypeId((cur) => (opts.some((o) => o.value === cur) ? cur : defaultTypeFor(f)));
  }, []);

  // --- Saved set-ups ---------------------------------------------------------
  // Everything the controls say, as one object: what gets starred, what gets
  // remembered, and what a saved chip puts back.
  const favorites = useScaleSetups((s) => s.favorites);
  const toggleFavorite = useScaleSetups((s) => s.toggle);
  const remember = useScaleSetups((s) => s.remember);
  const setup = useMemo<ScaleSetup>(
    () => ({
      family, rootName, typeId, octaves, startOctave, direction, bpm,
      instrumentId, expressive, interval, shiftPattern, pedalMidi,
    }),
    [family, rootName, typeId, octaves, startOctave, direction, bpm,
     instrumentId, expressive, interval, shiftPattern, pedalMidi],
  );
  const saved = isSaved(favorites, setup);
  // A diagnostic probe drives the controls from outside, so it must not overwrite
  // the player's own remembered set-up with the probe's.
  useEffect(() => {
    if (!preset) remember(setup);
  }, [setup, remember, preset]);

  // One tap puts every control back — including the family-specific parameter and
  // the tempo. Set family and type together rather than through `changeFamily`:
  // a saved pair is already consistent, so there is nothing to reconcile.
  const applySetup = useCallback((s: ScaleSetup) => {
    setFamily(s.family);
    setTypeId(s.typeId);
    setRootName(s.rootName);
    setOctaves(s.octaves);
    setStartOctave(s.startOctave);
    setDirection(s.direction);
    setBpm(s.bpm);
    setInstrumentId(s.instrumentId);
    setExpressive(s.expressive);
    setInterval(s.interval ?? "thirds");
    setShiftPattern(s.shiftPattern ?? "shiftReturn");
    setPedalMidi(s.pedalMidi ?? null);
  }, []);

  // Playing takes the screen; the controls are disabled mid-run anyway, so fold
  // them away rather than leave a dead wall of selects above the stage.
  useEffect(() => {
    if (active) setSetupOpen(false);
  }, [active]);

  const params = useMemo<ExerciseParams>(
    () => ({
      root, type, startOctave, octaves, direction, interval, shiftPattern,
      pedalMidi: pedal,
      beats: preset?.beats,
      span: preset?.span,
      pattern: preset?.pattern,
      maxMidi: instrument.high, // keep generated double stops / broken 3rds physically playable
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [root, type, startOctave, octaves, direction, interval, shiftPattern, pedal, instrument.high,
     preset?.span, preset?.pattern],
  );
  // A saved sheet (opened from the library reader's Play along) drives everything
  // below instead of the controls: it is a whole document, possibly several
  // exercises long, and its tempo is printed on the page. See `preset.sheet`.
  const sheet = preset?.sheet ?? null;
  const label = useMemo(
    () => (sheet ? sheet.title : exerciseLabel(family, params)),
    [sheet, family, params],
  );

  // Start octaves that keep the scale on the chosen instrument (e.g. E starts at
  // octave 4 on a violin, not 3 — E3 is below the open G string).
  const octaveOptions = useMemo(
    () => playableStartOctaves(root, octaves, instrument),
    [root, octaves, instrument],
  );
  // Keep the selected start octave valid as root/octaves/instrument change.
  useEffect(() => {
    if (octaveOptions.length === 0 || octaveOptions.includes(startOctave)) return;
    const nearest = octaveOptions.reduce((best, o) =>
      Math.abs(o - startOctave) < Math.abs(best - startOctave) ? o : best,
    );
    setStartOctave(nearest);
  }, [octaveOptions, startOctave]);

  // The exercise as beat slots (a slot = one or more simultaneous pitches). Every
  // family — scales, arpeggios, double stops, shifting, string crossing — flows
  // through this one shape into notation, timeline, and scoring.
  const slots = useMemo(() => buildExercise(family, params), [family, params]);
  // Key signature for the notation: diatonic scales/arpeggios print their sharps
  // or flats up front instead of accidental-per-note (0 = none). See keyFifths.
  const fifths = useMemo(() => keyFifths(root, type), [root, type]);
  // A sheet is played at whatever the tempo slider says, not only the tempo it was
  // saved at — so the document is rebuilt at the current bpm rather than read as-is.
  const atTempo = useMemo(() => (sheet ? { ...sheet, bpm } : null), [sheet, bpm]);
  // Notation copy omits the tempo mark so dragging BPM doesn't reload OSMD. A sheet
  // prints its mark either way: it is a document, and the tempo is part of it.
  const displayXml = useMemo(
    () => (atTempo ? sheetXml(atTempo) : exerciseToMusicXml(slots, bpm, label, fifths, false)),
    [atTempo, slots, label, fifths], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** What the SERVER grades — the same music, with the tempo mark it is judged against. */
  const gradedXml = useMemo(
    () => (atTempo ? sheetXml(atTempo) : exerciseToMusicXml(slots, bpm, label, fifths, true)),
    [atTempo, slots, bpm, label, fifths],
  );
  const timeline = useMemo(
    () => (atTempo ? sheetToTimeline(atTempo) : exerciseToTimeline(label, bpm, slots)),
    [atTempo, label, bpm, slots],
  );
  /**
   * Where this run's notation is filed in the sheet store — the CONTENT, not the title.
   *
   * The run's own `key` stays the display label, because that is what groups a piece in
   * history and what "your last go at this" compares against. The sheet store cannot
   * share it: the label says "A Major" for one octave from A4 on a violin and for three
   * from A3 on a cello alike, and putSheet overwrites, so a later take of one silently
   * replaced the notation an earlier take of the other was recorded against. History
   * pairs a run's results to noteheads by BEAT, so the old run then came back painted
   * onto the wrong register with the rest of the page left uncoloured. Both branches are
   * content-addressed: a saved sheet by its own id (tempo included — it prints its
   * metronome mark), a generated one by the full exercise spec.
   */
  const sheetKey = useMemo(
    () => (atTempo ? `sheet:${sheetId(atTempo)}` : `scale:${exerciseSpecKey(family, params)}`),
    [atTempo, family, params],
  );

  /**
   * Press Play: put the sheet on screen and start the count-in. `live.start` stays SYNCHRONOUS
   * in the gesture (a React state set does not await) so the AudioContext is still born inside
   * the tap — the recurring iOS rule, without which the count-in plays late or silent.
   */
  /**
   * The exercise this run was actually played on, frozen at Play.
   *
   * Every setup control — the slider, the +/- steppers, Root, Type, the routine
   * chips — is only disabled WHILE a take is running, so between the take
   * finishing and the player tapping "Get full report" they are free to dial in
   * the next go, and everything derived from the controls recomputes under the
   * result. Nudge 60 to 100 first and the recording was graded against a 600 ms
   * grid it was never played to: a player dead on the click was told they dragged
   * badly, and that verdict reached history and the student model. Tap the next
   * routine chip first and the report, graded correctly, was filed with the NEW
   * scale's name and key signature and painted onto the NEW scale's noteheads.
   * So the whole description of the take is captured here — tempo, both XML
   * copies, label, key, sheet slot and beat grid — and everything that describes
   * the take afterwards reads it from here, never from the controls.
   *
   * React state rather than a ref so the annotated sheet and the playback cursor
   * render from it too; it is set in the same gesture as `live.start`, so it is
   * in place before the count-in's first frame.
   */
  const [takeSnap, setTakeSnap] = useState<TakeSnapshot | null>(null);
  const controlsNow = useMemo<TakeSnapshot>(
    () => ({ bpm, gradedXml, displayXml, label, fifths, sheetKey, timeline }),
    [bpm, gradedXml, displayXml, label, fifths, sheetKey, timeline],
  );
  /** The take being described — frozen at Play while one is on screen, else the controls. */
  const take = takeContext(takeSnap, controlsNow, live.phase);
  const startLiveRun = useCallback(() => {
    setTakeSnap(controlsNow);
    setStageOpen(true);
    void live.start(timeline, { accompaniment: settings.accompaniment, expressive });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, settings.accompaniment, expressive, controlsNow]);

  // A finished take hands the screen back to the score + report on this page.
  useEffect(() => {
    if (live.phase === "done") setStageOpen(false);
  }, [live.phase]);

  // Record completed scale runs into practice history (live + upload). The
  // generated notation is stored alongside so history can re-show the run's
  // annotated sheet + feedback.
  const recordRun = useHistory((s) => s.record);
  // The id this take was logged under, so "better than your last go" compares
  // against the PREVIOUS scale run rather than against itself.
  const [loggedRunId, setLoggedRunId] = useState<string | null>(null);
  const saveSheet = useHistory((s) => s.saveSheet);
  // The deep report supersedes the on-device score for a scale take, exactly as it
  // does for a piece in PlayAlong — see getFullReport below.
  const refineRun = useHistory((s) => s.refine);
  const recordedRef = useRef<string | null>(null);
  /** The history row THIS take was logged as, so the deep report can supersede its
   *  score. A ref, not state: under a diagnostic preset the report is requested in
   *  the same commit the row is written, and a state value would still read null
   *  there. Cleared when the next run starts, and never set for a partial take
   *  (those are not logged — see scaleTake.shouldLogTake), so a full report on a
   *  stopped-early take cannot rewrite the previous take's row. */
  const refineTargetRef = useRef<string | null>(null);
  /** Which take the screen is on. A report requested for one take and landing
   *  after the next has started belongs to a take that is gone (see getFullReport). */
  const takeSeqRef = useRef(0);
  useEffect(() => {
    const rec = scaleTakeRecord(take, live, a4, expressive, new Date().toISOString());
    if (!rec || recordedRef.current === rec.id) return;
    recordedRef.current = rec.id;
    refineTargetRef.current = rec.id;
    setLoggedRunId(rec.id);
    saveSheet(rec.sheet.key, rec.sheet.xml);
    recordRun(rec.run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.phase, live.overall]);

  // A fresh live run invalidates the previous take's deep report + sheet cursor —
  // and its claim on the history row that report would have refined, and on the
  // "better than your last go" comparison. A request still in flight for that take
  // is disowned here too: it is no longer this screen's business whether it lands,
  // so the button must not go on saying "Analyzing…" over the new take.
  useEffect(() => {
    if (live.phase === "countin") {
      takeSeqRef.current += 1;
      setFullReport(null);
      setReportError(null);
      setReportBusy(false);
      setPlaybackBeat(null);
      setLoggedRunId(null);
      refineTargetRef.current = null;
    }
  }, [live.phase]);

  // Map a recording-playback time (seconds) onto a scale beat for the annotated
  // sheet's cursor. The take opens with a lead of silence (audio_offset_ms) then
  // the metronome count-in (one bar — see countInBeatsFor), so the scale's beat 0
  // sits that far in. Played to the metronome at the TAKE's tempo, so that's the
  // exact clock — the slider may have moved since.
  const playbackBeatFromTime = useCallback(
    (t: number): number | null => {
      if (!take.bpm) return null;
      const offsetSec = (fullReport?.audio_offset_ms ?? 0) / 1000;
      const countInSec = (countInBeatsFor(take.timeline) * 60) / take.bpm;
      const beats = ((t - offsetSec - countInSec) * take.bpm) / 60;
      return Math.max(0, Math.min(beats, take.timeline.totalBeats));
    },
    [take, fullReport],
  );

  // Send the finished live take to the server engine for the deep coaching report
  // (tendency, vibrato, weakest notes, annotated sheet) — the same engine the
  // upload path uses, one take grading two ways. The recording opens with the
  // metronome count-in, so tell the server how far in the scale's beat 0 falls
  // (recordingLeadMs) or it would anchor the grid on the clicks (see PlayAlong).
  const getFullReport = useCallback(async () => {
    if (!live.recordingUrl) return;
    const seq = takeSeqRef.current;
    setReportBusy(true);
    setReportError(null);
    try {
      const blob = await fetch(live.recordingUrl).then((r) => r.blob());
      const type = blob.type || "audio/webm";
      const ext = type.includes("mp4") ? ".m4a" : type.includes("ogg") ? ".ogg" : ".webm";
      const file = new File([blob], `scale-take${ext}`, { type });
      // Grade against the tempo-bearing XML (auto_tempo still refits to the take),
      // not the tempo-stripped notation copy used for on-screen rendering — and
      // against the exercise FROZEN AT PLAY, not whatever the controls say now
      // (see `takeSnap`): the tempo, so the recording is graded to the click it
      // was played to; and the label + key signature, so the student model files
      // the take under the scale that was played rather than the one selected
      // since. `take` already falls back to the controls for a take that predates
      // the snapshot.
      const lead = live.recordingLeadMs ?? undefined;
      // The tempo the metronome actually clicked this run at, so the deep report
      // grades timing against the same click the live score did.
      const rep = await api.analyzeWithScore(file, take.gradedXml, a4, expressive, true, lead,
                                             undefined, take.bpm);
      // Has the player started another go while the server was working? Then this
      // report is about a take that is no longer on screen, and showing it would
      // print take 1's score as take 2's, hang take 1's annotated sheet under take
      // 2's recording, and — once take 2 had been logged — rewrite TAKE 2's history
      // row with take 1's grades. It belongs to a take that is gone, so let it go.
      if (takeSeqRef.current === seq) {
        setFullReport(rep);
        // The deep report graded the SAME take, offline and with the whole take in
        // hand, so its score supersedes the on-device one everywhere the run is
        // read back — history, the uncapped archive behind it, the tempo ladder
        // and the routine-step clearing threshold. PlayAlong has always done this;
        // scales did not, so the screen showed the server's number while history
        // filed the live one, and a step could read "cleared" on a take the server
        // scored below the threshold. `refine` keeps the first number as
        // quickOverall and is idempotent, so re-fetching a report cannot
        // double-apply it.
        if (refineTargetRef.current) {
          refineRun(refineTargetRef.current, {
            overall: rep.overall_score,
            pitch: rep.pitch_score,
            rhythm: rep.rhythm_score,
          });
        }
      }
      // Fold the graded take into the server-side student model (best-effort;
      // signed-out / offline are silent no-ops). Under a diagnostic preset the
      // caller owns the timing — see ScalePreset.onGraded. This one goes even for
      // a take the screen has moved on from: the student really did play it.
      const commit = () => {
        void recordAnalyzedTake({
          report: rep,
          source: "scales",
          piece: { key: `scale:${take.label}`, title: take.label, kind: "scale" },
          metadata: {
            mode: "live",
            // The tempo the take was played at, not the slider's value now.
            bpm: take.bpm,
            a4,
            expressive,
            key_fifths: take.fifths,
            lead_ms: lead ?? null,
            partial: live.partial,
            tempo_bpm: rep.tempo_bpm ?? null,
            ...(preset?.tag
              ? { diagnostic_probe: preset.tag, diagnostic_attempt: preset.attempt ?? 1 }
              : {}),
          },
        });
      };
      // The skill check takes custody so it can drop a retried attempt; everyone
      // else (and any client that predates holdTake) sends straight away.
      if (preset?.holdTake) preset.holdTake(commit);
      else {
        commit();
        preset?.onGraded?.();
      }
    } catch (e) {
      // Same rule for the failure: an error from the previous take's request has
      // no business appearing under the take now on screen.
      if (takeSeqRef.current === seq) setReportError(e instanceof Error ? e.message : String(e));
    } finally {
      // …and it must not clear an "Analyzing…" that belongs to the newer take's request.
      if (takeSeqRef.current === seq) setReportBusy(false);
    }
  }, [live.recordingUrl, live.recordingLeadMs, live.partial, take, a4, expressive, refineRun]);

  // Under a diagnostic probe, run the server report as soon as a live take finishes.
  // The guided check can't ask the player to hunt for "Get full report" — and that
  // report IS the thing that seeds the skill model (the on-device live score never
  // leaves the phone), so without this a probe take would score on screen and then
  // silently teach the model nothing. Once per recording (the ref). Ordinary scales
  // practice is untouched: there, asking for the report stays a deliberate tap.
  const autoReportFor = useRef<string | null>(null);
  useEffect(() => {
    if (!preset?.tag || live.phase !== "done" || !live.recordingUrl) return;
    if (autoReportFor.current === live.recordingUrl) return;
    autoReportFor.current = live.recordingUrl;
    void getFullReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.tag, live.phase, live.recordingUrl]);

  const analyze = useCallback(
    async (file: File) => {
      setAudioError(null);
      setBusy(true);
      setReport(null);
      // Keep the uploaded take so you can hear yourself back alongside the report.
      setUploadRecording(URL.createObjectURL(file));
      try {
        const xml = gradedXml;
        // auto_tempo like the live path: without it the server grades on the marked
        // grid and tempo_bpm just echoes it, so the student model's tempo-adherence
        // check (score_bpm vs tempo_bpm) can never fire for uploaded takes.
        const rep = await api.analyzeWithScore(file, xml, a4, expressive, true);
        setReport(rep);
        // Same student-model ingest as the live path, tagged as an upload.
        const commit = () => {
          void recordAnalyzedTake({
            report: rep,
            source: "scales",
            piece: { key: `scale:${label}`, title: label, kind: "scale" },
            metadata: {
              mode: "upload",
              bpm,
              a4,
              expressive,
              key_fifths: fifths,
              tempo_bpm: rep.tempo_bpm ?? null,
              ...(preset?.tag
                ? { diagnostic_probe: preset.tag, diagnostic_attempt: preset.attempt ?? 1 }
                : {}),
            },
          });
        };
        if (preset?.holdTake) preset.holdTake(commit);
        else {
          commit();
          preset?.onGraded?.();
        }
        const date = new Date().toISOString();
        saveSheet(sheetKey, displayXml);
        recordRun({
          id: runId(date, `scale:${label}`, rep.overall_score),
          key: `scale:${label}`,
          title: label,
          date,
          kind: "upload",
          bpm,
          a4,
          overall: rep.overall_score,
          pitch: rep.pitch_score,
          rhythm: rep.rhythm_score,
          ...currentGraderStamp(expressive),
          grades: countGrades(rep.notes.map((n) => (n.pitch_name === "rest" ? null : n.grade))),
          detail: {
            notes: slimNotes(rep.notes),
            analysis: rep.analysis ?? null,
            warnings: rep.warnings,
            sheetKey,
          },
        });
      } catch (e) {
        setAudioError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [gradedXml, bpm, label, fifths, a4, expressive, recordRun, saveSheet, sheetKey, displayXml,
     setUploadRecording],
  );

  return (
    <div className="panel">
      <div className="row" style={{ gap: 12, alignItems: "center" }}>
        <strong style={{ flex: 1 }}>{sheet ? sheet.title : "Fundamentals"}</strong>
        {/* A saved sheet has nothing to star: it IS the saved thing, and it lives in
            the library rather than in this screen's chip row. */}
        {!sheet && (
          <button
            type="button"
            className="tonal"
            style={{ fontSize: "0.75rem" }}
            aria-pressed={saved}
            onClick={() => toggleFavorite(setup)}
            title={
              saved
                ? "Saved — tap to remove this set-up"
                : "Save this exercise, key, register, grading and tempo as one chip"
            }
          >
            {saved ? "★ Saved" : "☆ Save set-up"}
          </button>
        )}
      </div>

      {/* Saved set-ups. "Three-octave G melodic minor, up & down, expressive, 63 bpm"
          is eight controls to rebuild, and a student rebuilds the same handful every
          day. A chip restores all of them at once; the star above adds and removes. */}
      {!sheet && favorites.length > 0 && (
        <div
          className="row"
          style={{ gap: 6, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}
        >
          <span className="hint" style={{ margin: 0 }}>
            Saved
          </span>
          {favorites.map((f) => (
            <button
              key={setupId(f)}
              type="button"
              className="tonal"
              style={{
                fontSize: "0.75rem",
                outline: setupId(f) === setupId(setup) ? "2px solid var(--md-primary)" : undefined,
              }}
              disabled={active}
              onClick={() => applySetup(f)}
              title={setupSummary(f)}
            >
              {setupLabel(f)}
            </button>
          ))}
        </div>
      )}

      {/* What you are about to play, in one line, with every control that defines it
          folded in behind it. Tempo, the sheet and Play stay outside: those are what
          you touch between takes — the set-up is what you touch once. */}
      {sheet ? (
        <p className="hint" style={{ marginTop: 12 }}>{sheetSummary(sheet)}</p>
      ) : (
        <div className="row" style={{ gap: 10, marginTop: 12, alignItems: "center" }}>
          <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{setupSummary(setup)}</span>
          <button
            type="button"
            className={`advanced-toggle ${setupOpen ? "open" : ""}`}
            onClick={() => setSetupOpen((o) => !o)}
            aria-expanded={setupOpen}
          >
            {setupOpen ? "Done" : "Change"}
            <ChevronRightIcon />
          </button>
        </div>
      )}

      {/* A picked routine's steps stay in the open: while you are following one they
          ARE the control, so burying them behind Change would cost a tap per step. */}
      {routine && progress && (
        <>
          <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: "wrap" }}>
            {routine.steps.map((st, i) => (
              <button
                key={stepKey(st) + i}
                type="button"
                className="tonal"
                style={{
                  fontSize: "0.75rem",
                  opacity: progress.cleared[i] ? 0.65 : 1,
                  outline: i === progress.next ? "2px solid var(--md-primary)" : undefined,
                }}
                disabled={active}
                onClick={() => {
                  changeFamily(st.family);
                  setTypeId(st.typeId);
                  setRootName(st.rootName);
                  setOctaves(st.octaves);
                  setStartOctave(st.startOctave);
                  // Pin the step's family-specific params (else a double-stop step would
                  // launch with whatever interval was last selected).
                  setInterval(st.interval ?? "thirds");
                  setShiftPattern(st.shiftPattern ?? "shiftReturn");
                  setPedalMidi(st.pedalMidi ?? null);
                }}
              >
                {progress.cleared[i] ? "✓ " : i === progress.next ? "▶ " : ""}
                {stepTitle(st)}
              </button>
            ))}
          </div>
          <p className="hint" style={{ margin: "6px 0 0" }}>
            {progress.done
              ? "Complete — every step cleared."
              : `${progress.cleared.filter(Boolean).length}/${routine.steps.length} cleared · a step clears at ${ROUTINE_CLEAR}+`}
          </p>
        </>
      )}

      {/* The set-up itself. Two tiers on purpose: WHAT you play out here, and how the
          take is tuned and judged nested one level further in — that second set is
          chosen once and then never again, so it should not share a screen with the
          scale you pick every day. */}
      <div className={`advanced-panel ${setupOpen ? "open" : ""}`}>
        <div className="advanced-inner">
          {/* Guided routines: method-book-style scale sets with a tracked next step.
              Picking a step only presets the controls below — same engine, same grading. */}
          <div className="scale-controls" style={{ marginTop: 0 }}>
            <label className="a-ref">
              Routine
              <Select
                value={routineId}
                onChange={setRoutineId}
                disabled={active}
                options={[
                  { value: "", label: "Free practice" },
                  ...ROUTINES.map((r) => ({ value: r.id, label: r.title })),
                ]}
              />
            </label>
          </div>
          {routine && (
            <p className="hint" style={{ margin: 0 }}>
              {routine.blurb}
            </p>
          )}

          {/* Which exercise, in what key, over what register. Every family — scales,
              arpeggios, double stops, shifting, string crossing — runs the same engine. */}
          <div className="scale-controls" style={{ marginTop: 0 }}>
            <label className="a-ref">
              Exercise
              <Select
                value={family}
                onChange={(v) => changeFamily(v as ExerciseFamily)}
                disabled={active}
                options={FAMILY_OPTIONS}
              />
            </label>
            <label className="a-ref">
              Root
              <Select
                value={rootName}
                onChange={setRootName}
                disabled={active}
                options={ROOTS.map((r) => ({ value: r.name, label: r.name }))}
              />
            </label>
            <label className="a-ref scale-type">
              {baseTypeLabel(family)}
              <Select
                value={typeId}
                onChange={setTypeId}
                disabled={active}
                options={typeOptionsFor(family)}
              />
            </label>
            {family === "doubleStops" && (
              <label className="a-ref">
                Interval
                <Select
                  value={interval}
                  onChange={(v) => setInterval(v as DoubleStopInterval)}
                  disabled={active}
                  options={INTERVAL_OPTIONS}
                />
              </label>
            )}
            {family === "shifting" && (
              <label className="a-ref">
                Pattern
                <Select
                  value={shiftPattern}
                  onChange={(v) => setShiftPattern(v as ShiftPattern)}
                  disabled={active}
                  options={SHIFT_OPTIONS}
                />
              </label>
            )}
            {family === "stringCrossing" && (
              <label className="a-ref">
                Pedal string
                <Select
                  value={String(pedal)}
                  onChange={(v) => setPedalMidi(Number(v))}
                  disabled={active}
                  options={strings.map((s) => ({ value: String(s.midi), label: `${s.name} (open)` }))}
                />
              </label>
            )}
            <label className="a-ref">
              Start octave
              <Select
                value={startOctave}
                onChange={(v) => setStartOctave(Number(v))}
                disabled={active}
                options={octaveOptions.map((o) => ({ value: String(o), label: String(o) }))}
              />
            </label>
            <label className="a-ref">
              Octaves
              <Select
                value={octaves}
                onChange={(v) => setOctaves(Number(v))}
                disabled={active}
                options={[1, 2, 3, 4].map((o) => ({ value: String(o), label: String(o) }))}
              />
            </label>
            {/* Hidden, not disabled, for a drill that ignores it: a control that does
                nothing is a lie the summary used to repeat (exercises.hasDirection). */}
            {hasDirection(family, shiftPattern) && (
              <label className="a-ref">
                Direction
                <Select
                  value={direction}
                  onChange={(v) => setDirection(v as ScaleDirection)}
                  disabled={active}
                  options={[
                    { value: "up", label: "Up" },
                    { value: "updown", label: "Up & down" },
                  ]}
                />
              </label>
            )}
          </div>

          {/* How the take is tuned and judged — set once, then left alone. */}
          <div>
            <button
              type="button"
              className={`advanced-toggle ${advanced ? "open" : ""}`}
              onClick={() => setAdvanced((a) => !a)}
              aria-expanded={advanced}
            >
              Advanced
              <ChevronRightIcon />
            </button>
            <div className={`advanced-panel ${advanced ? "open" : ""}`}>
              <div className="advanced-inner">
                <div className="advanced-grid">
                  <label className="a-ref">
                    A4
                    <Select
                      value={a4}
                      onChange={(v) => setA4(Number(v))}
                      disabled={active}
                      options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
                    />
                  </label>
                  <label className="a-ref">
                    Instrument
                    <Select
                      value={instrumentId}
                      onChange={setInstrumentId}
                      disabled={active}
                      options={INSTRUMENTS.map((i) => ({ value: i.id, label: i.name }))}
                    />
                  </label>
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <label
                    className="check"
                    title="Forgive sharp leading tones / high notes (advanced)"
                  >
                    <input
                      type="checkbox"
                      checked={expressive}
                      onChange={(e) => setExpressive(e.target.checked)}
                      disabled={active}
                    />
                    Expressive intonation
                  </label>
                  <InfoButton label="What is expressive intonation?">
                    <strong>Expressive intonation</strong> grades you the way advanced
                    players actually tune: leading tones and high notes are allowed to
                    sit slightly sharp, so you won't be marked down for those musical
                    stretches. Leave it off for strict, even-tempered tuning.
                  </InfoButton>
                </div>
                <LiveSettingsBar settings={settings} disabled={active || previewing} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="scale-tempo">
        <label className="a-ref" style={{ flex: 1 }}>
          Tempo · {bpm} bpm
          <input
            type="range"
            min={MIN_BPM}
            max={MAX_BPM}
            value={bpm}
            onChange={(e) => setBpm(Number(e.target.value))}
            disabled={active}
          />
        </label>
        <div className="scale-bpm-step">
          <TapTempo onTap={setBpm} min={MIN_BPM} max={MAX_BPM} disabled={active} />
          <button className="zoom-btn" onClick={() => setBpm((b) => Math.max(MIN_BPM, b - 1))} disabled={active}>
            −
          </button>
          <button className="zoom-btn" onClick={() => setBpm((b) => Math.min(MAX_BPM, b + 1))} disabled={active}>
            +
          </button>
        </div>
      </div>

      {/* Reference notation. In Record-audio mode it sits here above the tabs; in
          Play-live mode it moves into the live view's `.play-notation` region so
          pressing Play live takes over the screen with the sheet — exactly like a
          piece play-along (see the LivePlayView `stageOnPlay` below). */}
      {mode === "audio" && (
        <Suspense
          fallback={
            <div className="omr-status">
              <span className="spinner" /> Rendering notation…
            </div>
          }
        >
          <ScoreView
            musicXml={displayXml}
            flaggedMeasures={[]}
            cursorBeat={listenBeat}
            onSeekBeat={busy ? undefined : (b) => listenRef.current?.playFrom(b)}
          />
        </Suspense>
      )}

      <div className="segmented" role="group" aria-label="Practice mode" style={{ marginTop: 12 }}>
        <button
          aria-pressed={mode === "live"}
          className={`segment ${mode === "live" ? "segment-active" : ""}`}
          onClick={() => setMode("live")}
          disabled={active}
        >
          Play live
        </button>
        <button
          aria-pressed={mode === "audio"}
          className={`segment ${mode === "audio" ? "segment-active" : ""}`}
          onClick={() => setMode("audio")}
          disabled={active}
        >
          Record audio
        </button>
      </div>

      {mode === "live" ? (
        <LivePlayView
          live={live}
          // The panel is headed for the take it shows: the result and "Hear your take"
          // below are the frozen take's, and the controls may have moved on to the
          // next scale before the player reads them.
          title={take.label}
          wrapperClass=""
          // A scale is the thing a student repeats most, so "better than your
          // last go" is where it reads most clearly — and the drill is exactly
          // where a beginner's absolute score sits still for weeks.
          improvement={
            loggedRunId && live.overall != null
              ? improvement(live.overall, runs, `scale:${take.label}`, loggedRunId)
              : null
          }
          // The take is played on the full-screen sheet, so bring the result back into view
          // when that closes.
          scrollToScoreOnDone
          controls={
            <>
              {/* The reference sheet for SETTING UP: tap a note to hear the scale from there
                  (the Listen preview), with the cursor following it. The RUN happens on the
                  full-screen stage below — a scale is one system, so keeping this one mounted
                  alongside costs almost nothing and keeps tap-to-listen where it has always
                  been. Once the deep report loads both give way to the graded annotated sheet,
                  so no two sheets stack. */}
              {!fullReport && (
                <div className="play-notation">
                  <Suspense
                    fallback={
                      <div className="omr-status">
                        <span className="spinner" /> Rendering notation…
                      </div>
                    }
                  >
                    <ScoreView
                      musicXml={displayXml}
                      flaggedMeasures={[]}
                      cursorBeat={active ? null : listenBeat}
                      onSeekBeat={active ? undefined : (b) => listenRef.current?.playFrom(b)}
                    />
                  </Suspense>
                </div>
              )}

              {/* The screen the scale is actually played on: the library reader, full screen,
                  with the count-in and the metronome over the page. Mounted as soon as there is
                  notation (not on Play) so the engraving is ready on the beat. */}
              {!fullReport && (
                <PerformStage
                  live={live}
                  musicXml={displayXml}
                  title={label}
                  subtitle={`${timeline.totalBeats} beats · ${bpm} bpm`}
                  // A drill is a few bars, so it is ENGRAVED on a narrower page rather than
                  // zoomed: big notes, wrapped to the next line by OSMD, the whole thing on one
                  // contained page. See `scaleEngraving.ts` for why zooming cannot do this.
                  engravingUnits={scaleEngravingUnits(exerciseMeasures(timeline.totalBeats))}
                  open={stageOpen || active}
                  onClose={() => setStageOpen(false)}
                  onPlay={startLiveRun}
                  canPlay={!previewing}
                  cursorBeat={
                    active && live.index >= 0
                      ? (timeline.notes[live.index]?.beatStart ?? null)
                      : null
                  }
                />
              )}
              <div className="row play-transport" style={{ marginTop: 12, gap: 8 }}>
                <span className="hint" style={{ flex: 1 }}>
                  {timeline.totalBeats} beats · {bpm} bpm
                </span>
                <ListenButton
                  ref={listenRef}
                  timeline={timeline}
                  a4={a4}
                  disabled={active}
                  onBeat={setListenBeat}
                  onPlayingChange={setPreviewing}
                />
                {active ? (
                  <>
                    {/* Reset abandons the take; Stop & analyze scores just the
                        notes played so far (only once notes are sounding). */}
                    <button className="tonal" onClick={live.stop}>
                      Reset
                    </button>
                    {live.phase === "playing" && (
                      <button className="primary" onClick={live.finishHere}>
                        Stop &amp; analyze
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {/* Read the scale full screen without grading anything — the same sheet the
                        take is played on, just with nothing running on it yet. */}
                    {!fullReport && (
                      <button className="tonal" onClick={() => setStageOpen(true)}>
                        Open the sheet
                      </button>
                    )}
                    <button className="primary" disabled={previewing} onClick={startLiveRun}>
                      Play live
                    </button>
                  </>
                )}
              </div>
              {/* Post-run: hear your take, then optionally send it to the server
                  engine for the deep report + annotated sheet (same flow as the
                  library play-along). Hidden during the run; shown inline once the
                  stage collapses back. Once the report loads the player moves down
                  to sit above the sheet and drive its playback cursor. */}
              <div className="play-results">
                {live.phase === "done" && live.recordingUrl && !fullReport && (
                  <RecordingPlayer url={live.recordingUrl} label="Hear your take" exportName={take.label} />
                )}
                {live.phase === "done" && live.recordingUrl && !fullReport && (
                  <div className="row" style={{ marginTop: 8, gap: 8, alignItems: "center" }}>
                    <button
                      className="tonal"
                      onClick={() => void getFullReport()}
                      disabled={reportBusy}
                    >
                      {reportBusy ? "Analyzing…" : "Get full report"}
                    </button>
                    <span className="hint" style={{ flex: 1 }}>
                      Send this take to the server engine for the deep report — tendency,
                      vibrato, weakest notes, annotated sheet.
                      {live.partial && " Stopped early, so unplayed notes count as missing."}
                    </span>
                  </div>
                )}
                {reportError && <p className="status-bad mono">{reportError}</p>}
                {fullReport && (
                  <>
                    <div className="score-summary">
                      <span className="big-score">{fullReport.overall_score}</span>
                      <span className="hint">
                        / 100 &nbsp;·&nbsp; pitch {fullReport.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                        {fullReport.rhythm_score ?? "n/a"}
                      </span>
                    </div>
                    <ReportSummary report={fullReport} />
                    {fullReport.analysis && <PracticePlan analysis={fullReport.analysis} />}
                    {live.recordingUrl && (
                      <RecordingPlayer
                        url={live.recordingUrl}
                        label="Hear your take"
                        onProgress={(t, _dur, playing) =>
                          setPlaybackBeat(playing || t > 0.05 ? playbackBeatFromTime(t) : null)
                        }
                      />
                    )}
                    <Suspense
                      fallback={
                        <div className="omr-status">
                          <span className="spinner" /> Loading annotated sheet…
                        </div>
                      }
                    >
                      <AnnotatedScore
                        // The take's own notation: the controls may have moved on
                        // to another scale since, and its noteheads are not these.
                        musicXml={take.displayXml}
                        notes={fullReport.notes}
                        cursorBeat={playbackBeat}
                        confidenceCalibrated={fullReport.analysis?.confidence_calibrated}
                      />
                    </Suspense>
                    <details className="note-list-details">
                      <summary>Show every note</summary>
                      <ReportNotes notes={fullReport.notes} />
                    </details>
                  </>
                )}
              </div>
            </>
          }
          hint={
            isPolyphonic(family)
              ? "A 4-beat count-in clicks you in, then play each double stop on the beat. Live grades your lower note in real time; tap Get full report to grade both voices on the server."
              : "A 4-beat count-in clicks you in, then play the exercise one note per beat. Each note colors green/yellow/red live; the final score is your average intonation. On-device — or send your take for the full server report (tendency, vibrato, annotated sheet)."
          }
        />
      ) : (
        <>
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <input
              ref={fileRef}
              type="file"
              accept="audio/*,.wav,.aiff,.aif,.m4a,.mp3"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void analyze(f);
                e.target.value = "";
              }}
            />
            <ListenButton
              ref={listenRef}
              timeline={timeline}
              a4={a4}
              disabled={busy}
              onBeat={setListenBeat}
              onPlayingChange={setPreviewing}
            />
            <button className="primary" onClick={() => fileRef.current?.click()} disabled={busy}>
              {busy ? "Analyzing…" : "Upload recording"}
            </button>
          </div>

          {uploadUrl && <RecordingPlayer url={uploadUrl} label="Your recording" exportName={label} />}

          {report && (
            <>
              <div className="score-summary">
                <span className="big-score">{report.overall_score}</span>
                <span className="hint">
                  / 100 &nbsp;·&nbsp; pitch {report.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                  {report.rhythm_score ?? "n/a"}
                </span>
              </div>
              <ReportSummary report={report} />
              <Suspense
                fallback={
                  <div className="omr-status">
                    <span className="spinner" /> Loading annotated sheet…
                  </div>
                }
              >
                <AnnotatedScore
                  musicXml={displayXml}
                  notes={report.notes}
                  exportName={label}
                  confidenceCalibrated={report.analysis?.confidence_calibrated}
                />
              </Suspense>
              <details className="note-list-details">
                <summary>Show every note</summary>
                <ReportNotes notes={report.notes} />
              </details>
            </>
          )}
          {audioError && <p className="status-bad mono">{audioError}</p>}
          <p className="hint">
            Play the scale to a metronome at {bpm} bpm and upload the recording; the engine grades
            each note for intonation and timing. Requires the backend running.
          </p>
        </>
      )}
    </div>
  );
}
