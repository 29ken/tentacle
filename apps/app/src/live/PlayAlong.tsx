import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiBaseUrl, type AnalyzeTarget, type PerformanceReport, type ScorePart } from "../api/client.ts";
import { recordAnalyzedTake } from "../api/student.ts";
import { improvement } from "../scoring/improvement.ts";
import { TempoSlider } from "../components/TempoSlider.tsx";
import { RecordingPlayer } from "../components/RecordingPlayer.tsx";
import HomeworkTurnIn from "../classroom/HomeworkTurnIn.tsx";
import { liveNoteResults } from "./liveReport.ts";
import { useLiveScore } from "./useLiveScore.ts";
import { useWakeLock } from "./useWakeLock.ts";
import {
  barAtBeat,
  barCount as barsIn,
  countInBeatsFor,
  sliceTimeline,
  timelineFromNotes,
  type PlayTimeline,
} from "./timeline.ts";
import {
  defaultPlayPart,
  fetchAccompaniment,
  type PartFetcher,
} from "./accompanimentParts.ts";
import { tempoAdvice } from "./tempoCoach.ts";
import { LivePlayView } from "./LivePlayView.tsx";
import { PerformStage } from "./PerformStage.tsx";
import { stagePresence } from "./stagePresence.ts";
import { reportLanding } from "./reportLanding.ts";
import { seededBpm } from "./tempoSeed.ts";
import { TuneCheckOverlay } from "./TuneCheckOverlay.tsx";
import { useTuneGate } from "./useTuneGate.ts";
import { markScoreId } from "../library/layout/readerGeometry.ts";
import { LiveSettingsBar, useLiveSettings, type PartChoice } from "./LiveSettings.tsx";
import { StageControls, type SectionPick, type StagePanel } from "./StageControls.tsx";
import { PracticePlan } from "../scoring/PracticePlan.tsx";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import { countGrades, runId } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { currentGraderStamp } from "../state/useSkillLevel.ts";

// OSMD notation, lazy (shared chunk with the library/OMR viewers).
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);
const AnnotatedScore = lazy(() =>
  import("../scoring/AnnotatedScore.tsx").then((m) => ({ default: m.AnnotatedScore })),
);

interface PlayAlongProps {
  /** Built-in piece id (string) or a library reference. Omit when supplying a timeline. */
  target?: AnalyzeTarget;
  /** A ready-made timeline (e.g. an uploaded MusicXML) — skips the backend fetch. */
  suppliedTimeline?: PlayTimeline | null;
  title: string;
  subtitle?: string;
  /** MusicXML URL to show the notation in front during play (optional). */
  musicXmlUrl?: string;
  /** Raw MusicXML to show the notation in front (for an uploaded piece). */
  musicXml?: string;
  /** Forgive sharp leading/high notes (advanced/expressive intonation). */
  expressive?: boolean;
  /** Outer wrapper class — "" when embedded inside another panel. */
  wrapperClass?: string;
  /** The piece's MusicXML file, for grading an uploaded/own piece's live take
   *  server-side ("Get full report"). Library/built-in pieces use `target`. */
  analyzeScoreFile?: File;
  /** Fires once per completed run with its overall score (drives drill ladders). */
  onRunDone?: (overall: number) => void;
  /** Fires when a live run actually starts (count-in begins) — lets a practice
   *  step check itself off only once the player really plays, not on open. */
  onStarted?: () => void;
  /**
   * Open with a passage already bracketed — "bars 12–24, start at ♩=60". How a
   * teacher's passage assignment lands: the section bracket and its per-slice
   * run tracking already exist, this just sets them from outside. Out-of-range
   * bars clamp exactly as a hand-made selection would. The player can still
   * clear or move the bracket — it's a starting point, not a cage.
   */
  initialSlice?: { from?: number; to?: number; bpm?: number } | null;
  /**
   * Skip the setup screen: open straight onto the full-screen sheet, with the run's conditions
   * on its own bottom bar (see `StageControls`). This is what "Play along live" now means — the
   * setup page in front of the music was the thing being asked about, and every control it held
   * makes more sense over the notation it refers to. What stays behind the sheet is only the
   * REPORT, which is where a finished take lands.
   *
   * Only for a piece that HAS a sheet: a generated drill with no notation still needs the setup
   * screen, because there is no page to put anything on.
   */
  stageOnly?: boolean;
  /** Leave the piece entirely — the ✕ on the sheet when there is no take behind it to show. */
  onExit?: () => void;
  /**
   * Switch this piece to the upload-and-grade path — offered on the sheet's own bar, beside
   * Play live (see `PerformStage.onScoreRecording`). The library piece page that used to ask
   * live-or-upload is gone, so the sheet is where the question now lives.
   */
  onScoreRecording?: () => void;
  /** Let the sheet's Expressive chip write back to whoever owns that grading option. */
  onExpressiveChange?: (on: boolean) => void;
}

/**
 * Live play-along against a real piece (SmartMusic/MakeMusic style): fetch the
 * note timeline from the backend (or use a supplied one), count you in with a
 * metronome, then grade your intonation note-by-note in real time as you play.
 * The take is recorded so you can hear yourself back afterwards. Complements the
 * upload-and-grade path (server-side librosa) — this one runs entirely on-device.
 */
export function PlayAlong({
  target,
  suppliedTimeline,
  title,
  subtitle,
  musicXmlUrl,
  musicXml,
  expressive,
  wrapperClass,
  analyzeScoreFile,
  onRunDone,
  onStarted,
  initialSlice = null,
  stageOnly = false,
  onExit,
  onScoreRecording,
  onExpressiveChange,
}: PlayAlongProps) {
  const live = useLiveScore();
  const settings = useLiveSettings();
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  // Multi-part "play with accompaniment": every part the piece has, the one the
  // player plays (graded), and the server's default soloist. `playPart` is null
  // until the player picks a non-default part. A single-part piece leaves `parts`
  // empty and shows no part UI.
  const [parts, setParts] = useState<ScorePart[]>([]);
  const [defaultPart, setDefaultPart] = useState(0);
  const [playPart, setPlayPart] = useState<number | null>(null);
  // Playback tempo — defaults to the score's marking, then the player can adjust
  // it (slower to learn, faster to push). null until the timeline loads.
  const [bpm, setBpm] = useState<number | null>(initialSlice?.bpm ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Section practice: play just bars [from..to], and loop the selection.
  const [loop, setLoop] = useState(false);
  const [fromBar, setFromBar] = useState<number | null>(initialSlice?.from ?? null);
  const [toBar, setToBar] = useState<number | null>(initialSlice?.to ?? null);
  // Server-side deep report on the finished live take ("Get full report").
  const [fullReport, setFullReport] = useState<PerformanceReport | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  /** Which take is on screen. Bumped by every count-in, so a deep report that comes
   *  back from the server after the player has started another go can tell that the
   *  take it describes is gone (analysing a whole take takes many seconds). */
  const takeSeqRef = useRef(0);
  /** The tempo the current take was played to. The slider can move the moment a take
   *  ends — the next go is usually why — and the click the server grades against, like
   *  the cursor on the annotated sheet, has to be the metronome the player HEARD. */
  const runBpmRef = useRef<number | null>(null);
  // Where the recording playback currently is, in full-score beats — drives the
  // cursor on the annotated sheet while you "hear your take". null = not playing.
  const [playbackBeat, setPlaybackBeat] = useState<number | null>(null);
  /**
   * Is the full-screen sheet (`PerformStage`) showing? Opened by pressing Play — a take is
   * played ON the sheet, not on the setup screen — and by the preview, so the piece can also
   * just be READ full screen before anything is graded.
   */
  const [stageOpen, setStageOpen] = useState(stageOnly);
  /** Which of the stage's control panels is open, and where the section pick has got to. */
  const [stagePanel, setStagePanel] = useState<StagePanel>(null);
  const [sectionPick, setSectionPick] = useState<SectionPick>(null);
  const [pendingFrom, setPendingFrom] = useState<number | null>(null);
  const onRunDoneRef = useRef(onRunDone);
  onRunDoneRef.current = onRunDone;
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;

  const active = live.phase === "countin" || live.phase === "playing";
  const busy = active;
  // Tell the caller the moment a real run begins (count-in / playing), so a
  // practice step is only checked off once the player actually plays.
  useEffect(() => {
    if (active) onStartedRef.current?.();
  }, [active]);
  // Hands are on the instrument — don't let the screen lock mid-piece.
  useWakeLock(active);
  // Stable key so the effect re-runs only when the actual source changes.
  const targetKey = target
    ? typeof target === "string"
      ? target
      : `${target.source}:${target.id}`
    : "supplied";

  // How to fetch a given part's timeline for THIS piece — a library/built-in ref
  // routes through `/…/notes?part=`, an uploaded file through `POST /score/notes?part=`.
  // Null for a generated drill/scale (a `suppliedTimeline` with no source): those are
  // single-line, so there's nothing to pick a part from or accompany.
  const fetcher: PartFetcher | null = useMemo(() => {
    if (target) return (part) => api.getTimeline(target, part);
    if (analyzeScoreFile) return (part) => api.scoreNotesFromXml(analyzeScoreFile, part);
    return null;
  }, [target, analyzeScoreFile]);

  // The part the player is graded on: their pick, else the server's default soloist.
  const playedPart = playPart ?? defaultPart;
  // The server's deep report (`/analyze`) always grades the default soloist — it has
  // no part parameter — so "Get full report" is only offered when the played part IS
  // that default (or the piece is single-part). Playing a non-default part is a live,
  // on-device feature; the server deep report for a chosen part is deferred.
  const serverGradesPlayedPart = parts.length < 2 || playedPart === defaultPart;

  // The "you play" picker + accompaniment toggle only exist for a multi-part piece.
  const partChoice: PartChoice | undefined =
    parts.length >= 2 ? { parts, playPart: playedPart, setPlayPart: setPlayPart } : undefined;

  // How many printed bars the piece spans (bar 1 includes any anacrusis).
  const barCount = useMemo(() => (timeline ? barsIn(timeline) : 1), [timeline]);

  /** A tap on the notation while picking: first tap sets the start, second closes the range.
   *  Tapped in either order — the pair is sorted, so "from the end backwards" works too. */
  const pickBeat = useCallback(
    (beat: number) => {
      if (!timeline) return;
      const bar = barAtBeat(timeline, beat);
      if (sectionPick === "start") {
        setPendingFrom(bar);
        setSectionPick("end");
        return;
      }
      if (sectionPick !== "end") return;
      const first = pendingFrom ?? bar;
      setFromBar(Math.min(first, bar));
      setToBar(Math.max(first, bar));
      setPendingFrom(null);
      setSectionPick(null);
    },
    [timeline, sectionPick, pendingFrom],
  );

  /**
   * The beat window a printed bar range occupies — bar 1 starting at beat 0 so it carries any
   * anacrusis with it, as `barCount`/`barAtBeat` have it. One formula, used both to CUT the take
   * and to BRACKET it on the page, so the yellow marks can never sit where the music won't.
   */
  const barWindow = useCallback(
    (from: number, to: number): { lo: number; hi: number } | null => {
      if (!timeline) return null;
      const per = timeline.beatsPerMeasure;
      const f = Math.max(1, Math.min(from, barCount));
      const t = Math.max(f, Math.min(to, barCount));
      return {
        lo: f === 1 ? 0 : timeline.pickupBeats + (f - 1) * per,
        hi: Math.min(timeline.totalBeats, timeline.pickupBeats + t * per),
      };
    },
    [timeline, barCount],
  );

  // The timeline actually played: the full piece, or the chosen bar range cut
  // out of it. The slice is rebased to beat 0; `lo` maps positions back onto
  // the full notation for the cursor.
  const play = useMemo(() => {
    if (!timeline) return null;
    const from = Math.max(1, Math.min(fromBar ?? 1, barCount));
    const to = Math.max(from, Math.min(toBar ?? barCount, barCount));
    if (from <= 1 && to >= barCount) {
      return { tl: timeline, lo: 0, hi: timeline.totalBeats, sliceTag: null as string | null };
    }
    const { lo, hi } = barWindow(from, to)!;
    const sliceTag = `bars ${from}–${to}`;
    return { tl: sliceTimeline(timeline, lo, hi, `${title} · ${sliceTag}`), lo, hi, sliceTag };
  }, [timeline, fromBar, toBar, barCount, title, barWindow]);

  /**
   * What the sheet brackets in yellow.
   *
   * Between the two taps the pick is HALF MADE — a start and no end — and it is drawn that way:
   * `pending` puts the opening handle at the first-tapped bar and nothing else, so the page shows
   * "the section starts here", not "this bar is chosen". The second tap is what closes the bracket
   * and washes the span.
   *
   * Nothing at all while the whole piece is selected: a bracket around everything says nothing and
   * would only sit over the music.
   */
  const sectionBeats = useMemo(() => {
    if (sectionPick === "end" && pendingFrom != null) {
      const w = barWindow(pendingFrom, pendingFrom);
      return w && { from: w.lo, to: w.hi, pending: true };
    }
    return play?.sliceTag ? { from: play.lo, to: play.hi } : null;
  }, [sectionPick, pendingFrom, play, barWindow]);

  // Map a recording-playback time (seconds) onto a full-score beat for the cursor.
  // A live take is played to the metronome at the RUN tempo, so that tempo (not the
  // server's fitted average) is the exact clock for both the count-in and the piece
  // — using it keeps the cursor in sync instead of drifting. The recording starts
  // with a short lead of silence (audio_offset_ms) then the count-in of clicks
  // (one bar, less any pickup — see countInBeatsFor), so the piece's beat 0 sits
  // that far in. `lo` shifts a bar-range slice back onto the full notation.
  const playbackBeatFromTime = useCallback(
    (t: number): number | null => {
      if (!play) return null;
      // The metronome tempo the take was played to — pinned at its start, so moving
      // the slider afterwards can't slide the cursor off the take being heard.
      const playBpm = runBpmRef.current ?? bpm ?? play.tl.bpm;
      if (!playBpm) return null;
      const offsetSec = (fullReport?.audio_offset_ms ?? 0) / 1000;
      const countInSec = (countInBeatsFor(play.tl) * 60) / playBpm;
      const beats = ((t - offsetSec - countInSec) * playBpm) / 60;
      return play.lo + Math.max(0, Math.min(beats, play.tl.totalBeats));
    },
    [play, bpm, fullReport],
  );

  // Record every COMPLETED live run into practice history (once per completion).
  // Bar-range runs record under their own key so a 2-bar loop can never pose as
  // a full-piece score in the trends. A "Stop & analyze" take is an in-the-moment
  // check of the part just played, not a finished run, so it is never logged.
  const recordRun = useHistory((s) => s.record);
  // Past takes, for the "better than your last go" line on the result.
  const runs = useHistory((s) => s.runs);
  const refineRun = useHistory((s) => s.refine);
  const saveSheet = useHistory((s) => s.saveSheet);
  const recordedRef = useRef<string | null>(null);
  /** The history run THIS take was logged as, so the deep report can supersede
   *  its score. Cleared when the next run starts, and never set for a partial
   *  take (those are not logged at all) — so a full report on a stopped-early
   *  take can't rewrite the previous take's row. */
  const refineTargetRef = useRef<string | null>(null);
  // The history key + id this take was logged under, so the report can compare
  // it with the previous go at the same piece. Set when the run is recorded.
  const [loggedRun, setLoggedRun] = useState<{ key: string; id: string } | null>(null);
  useEffect(() => {
    if (live.phase !== "done" || live.overall == null || live.partial) return;
    const date = new Date().toISOString();
    const sliceTag = play?.sliceTag ?? null;
    // A non-default part is a distinct thing to track (playing the piano line isn't
    // the same drill as the violin line), so tag it into the history key/title so
    // the two don't share a trend.
    const partName =
      parts.length >= 2 && playedPart !== defaultPart
        ? parts.find((p) => p.index === playedPart)?.name ?? `part ${playedPart}`
        : null;
    const variant = [sliceTag, partName].filter(Boolean).join(", ") || null;
    const id = runId(date, `live:${targetKey}:${variant ?? "full"}`, live.overall);
    if (recordedRef.current === id) return;
    recordedRef.current = id;
    refineTargetRef.current = id;
    const baseKey = target
      ? typeof target === "string"
        ? `builtin:${target}`
        : `${target.source}:${target.id}`
      : `own:${title}`;
    // Sheet reference for the history detail view: an uploaded piece's XML is
    // stored client-side (under the base key — the sheet is the full piece even
    // for a bar-range run); library/built-in pieces re-fetch by API path.
    let sheetKey: string | undefined;
    if (musicXml) {
      sheetKey = baseKey;
      saveSheet(baseKey, musicXml);
    }
    const base = apiBaseUrl();
    const sheetUrl =
      !musicXml && musicXmlUrl
        ? musicXmlUrl.startsWith(base)
          ? musicXmlUrl.slice(base.length)
          : musicXmlUrl
        : undefined;
    setLoggedRun({ key: variant ? `${baseKey}:${variant}` : baseKey, id });
    recordRun({
      id,
      key: variant ? `${baseKey}:${variant}` : baseKey,
      title: variant ? `${title} (${variant})` : title,
      date,
      kind: "live",
      bpm: bpm ?? undefined,
      a4: live.a4,
      overall: live.overall,
      ...currentGraderStamp(expressive),
      grades: countGrades(live.notes.map((n) => n.grade)),
      detail: play
        ? {
            // Server-style per-note results synthesized from the live grades,
            // offset back onto the full score when a bar range was played.
            notes: liveNoteResults(live.notes, play.tl.notes, live.a4, play.lo),
            sheetKey,
            sheetUrl,
          }
        : undefined,
    });
    onRunDoneRef.current?.(live.overall);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.phase, live.overall]);

  // A fresh run invalidates the previous take's deep report — and its claim on
  // the history row that report would have refined. A request still in flight for
  // that take is disowned here too: it is no longer this screen's business whether
  // it lands, so the button must not go on saying "Analyzing…" over the new take.
  useEffect(() => {
    if (live.phase === "countin") {
      takeSeqRef.current += 1;
      setFullReport(null);
      setReportError(null);
      setReportBusy(false);
      refineTargetRef.current = null;
    }
  }, [live.phase]);

  // The OTHER parts, fetched AHEAD of the tap (see the effect below) so pressing
  // Play can hand them straight to the scorer. It must NOT fetch inside the Play
  // handler: an await there would land the AudioContext outside the user gesture,
  // and mobile browsers only let a gesture-born context make sound — the whole
  // count-in/metronome would then play late or silent (the recurring iOS gotcha).
  const [accompanimentFull, setAccompanimentFull] = useState<PlayTimeline | null>(null);
  useEffect(() => {
    const want = settings.accompaniment.accompaniment && !!fetcher && parts.length >= 2;
    if (!want) {
      setAccompanimentFull(null);
      return;
    }
    let cancelled = false;
    // Best-effort: a failed fetch just leaves no backing track (the run still plays).
    fetchAccompaniment(fetcher!, parts, playedPart, title)
      .then((tl) => !cancelled && setAccompanimentFull(tl))
      .catch(() => !cancelled && setAccompanimentFull(null));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.accompaniment.accompaniment, targetKey, parts, playedPart, title]);

  // Begin a graded run of `tl`. Synchronous through `live.start` (which creates the
  // audio context inside this gesture); the accompaniment is already in hand from the
  // prefetch above. A bar-range run cuts the same window out of the accompaniment so
  // it stays lined up with the (rebased) graded slice.
  const startRun = useCallback(
    (tl: PlayTimeline) => {
      // Pin the tempo this take is being played at, before anything can move the
      // slider under it (see `runBpmRef`). `tl.bpm` is already the run tempo —
      // every caller resolves the slider against the score's marking first.
      runBpmRef.current = tl.bpm;
      let accompanimentParts: PlayTimeline | null = null;
      if (settings.accompaniment.accompaniment && accompanimentFull && play) {
        accompanimentParts = play.sliceTag
          ? sliceTimeline(accompanimentFull, play.lo, play.hi)
          : accompanimentFull;
      }
      void live.start(tl, {
        accompaniment: settings.accompaniment,
        accompanimentParts,
        expressive,
      });
    },
    [settings.accompaniment, accompanimentFull, play, live, expressive],
  );

  /**
   * Press Play: put the sheet on screen and start the count-in.
   *
   * `setStageOpen` first and `startRun` still SYNCHRONOUS in the gesture — a React state set
   * does not await, so the AudioContext is still born inside the tap. (An await here is the
   * recurring iOS gotcha: a context created outside the gesture is allowed to exist but not to
   * make sound, and the count-in would play late or silent.)
   */
  const beginRun = useCallback(() => {
    if (!play) return;
    // Nothing from the set-up stays over the music once it is being played.
    setStagePanel(null);
    setSectionPick(null);
    setStageOpen(true);
    startRun({ ...play.tl, bpm: bpm ?? play.tl.bpm });
  }, [play, bpm, startRun]);

  /**
   * Pressing Play may first ask for an open string (see tuneCheck.ts) — rarely,
   * and always skippable. When nothing is due this runs `beginRun` synchronously,
   * so the ordinary path is untouched, gesture and all.
   *
   * Only the PLAYER'S press goes through the gate. The Loop re-trigger below calls
   * `startRun` directly and must keep doing so: it fires from a timer with no
   * gesture behind it, and interrupting a loop to ask about tuning would be
   * exactly the nagging this is written to avoid.
   */
  const tuneGate = useTuneGate();
  const pressPlay = useCallback(() => tuneGate.request(beginRun), [tuneGate, beginRun]);

  /**
   * Leave the sheet. With the setup screen gone (`stageOnly`) the sheet IS the piece, so ✕ goes
   * back to where the piece was opened from — EXCEPT once there is a finished take, when what is
   * behind the sheet is that take's report and closing means "show me it".
   */
  const closeStage = useCallback(() => {
    setStagePanel(null);
    setSectionPick(null);
    if (stageOnly && onExit && live.phase !== "done") {
      onExit();
      return;
    }
    setStageOpen(false);
  }, [stageOnly, onExit, live.phase]);

  // A finished take hands the screen back to the report below — unless Loop is on, when the
  // sheet stays up for the next pass through the selection. A take stopped early ("Stop &
  // analyze") is the exception even with Loop on: the player asked to look at the partial
  // analysis, so hand the screen back rather than covering it with the next count-in.
  useEffect(() => {
    if (live.phase === "done" && (!loop || live.partial)) setStageOpen(false);
  }, [live.phase, loop, live.partial]);

  // Loop: when a run completes with Loop on, play the selection again after a
  // breath. Stop exits via phase "idle", so it can never re-trigger — and a take
  // stopped early is excluded too, so "Stop & analyze" shows its report instead of
  // relaunching the loop over it.
  useEffect(() => {
    if (!loop || live.phase !== "done" || live.partial || !play) return;
    const t = window.setTimeout(() => {
      void startRun({ ...play.tl, bpm: bpm ?? play.tl.bpm });
    }, 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loop, live.phase]);

  // Send the finished take to the server engine for the deep coaching report
  // (tendency, vibrato, weakest bars, annotated sheet) — one take, two engines.
  const getFullReport = useCallback(async () => {
    if (!live.recordingUrl || (!target && !analyzeScoreFile)) return;
    // Which take this report is about, and which history row that take was logged
    // as — both captured NOW. The next count-in bumps the one and clears the other,
    // and the answer lands many seconds from here (see reportLanding).
    const take = takeSeqRef.current;
    const refineTarget = refineTargetRef.current;
    setReportBusy(true);
    setReportError(null);
    try {
      const blob = await fetch(live.recordingUrl).then((r) => r.blob());
      const type = blob.type || "audio/webm";
      const ext = type.includes("mp4") ? ".m4a" : type.includes("ogg") ? ".ogg" : ".webm";
      const file = new File([blob], `live-take${ext}`, { type });
      // The recording began before the one-bar metronome count-in, so the take
      // opens with the count-in, not the music. Tell the server how far in beat 0
      // falls so it grades the notes, not the count-in (see useLiveScore.recordingLeadMs).
      const lead = live.recordingLeadMs ?? undefined;
      // A "Stop & analyze" take only sounded the first part of the piece. Tell the
      // server how many notes were reached so it grades just those — matching the
      // live report, which excludes the unplayed tail rather than scoring it against
      // the post-stop silence/metronome bleed (and counting it as missing). Only for
      // a full-piece run (lo === 0): a bar-range slice's note indices don't line up
      // with the whole-piece score the server grades against.
      const gradedNotes =
        live.partial && (play?.lo ?? 0) === 0
          ? live.notes.reduce((m, n, i) => (n.grade !== null ? i + 1 : m), 0)
          : undefined;
      // The tempo this run was clocked at — the metronome the player heard, and the
      // grid the on-screen score already graded every onset against. The uploaded
      // score can't supply it: the tempo slider overrides the file's own marking. Read
      // from the run's own pin, not the slider, which has usually already been dragged
      // to whatever the player means to try next.
      const click = runBpmRef.current ?? bpm ?? play?.tl.bpm ?? undefined;
      const r = target
        ? await api.analyze(file, target, live.a4, expressive, true, lead, gradedNotes, click)
        : await api.analyzeWithScore(
            file,
            analyzeScoreFile!,
            live.a4,
            expressive,
            true,
            lead,
            gradedNotes,
            click,
          );
      // Has the player started another go while the server was working? Then this
      // report is about a take that is no longer on screen, and showing it would be
      // a lie: take 1's score as take 2's "refined" number, take 1's annotated sheet
      // hung under it. But the row it refines is take 1's own — captured above,
      // before the request — so that part goes ahead either way (reportLanding).
      const landing = reportLanding({ take, current: takeSeqRef.current, refineTarget });
      if (landing.show) setFullReport(r);
      // The deep report graded the SAME take — offline, from the recording, with
      // the whole take in hand — so its score supersedes the on-device one
      // everywhere the take is read back: practice history, the uncapped run
      // archive behind it, and the class homework take on offer (which follows
      // the history store — see classroom/homeworkReporter). Showing the refined
      // number while filing the quick one would be worse than showing both — and
      // so would filing the quick one while the student model gets the refined.
      if (landing.refine) {
        refineRun(landing.refine, {
          overall: r.overall_score,
          pitch: r.pitch_score,
          rhythm: r.rhythm_score,
        });
      }
      // Fold the graded take into the server-side student model. Best-effort —
      // signed-out / offline are silent no-ops. Capture cheap context with the
      // take now; it cannot be reconstructed later. This one goes even for a take
      // the screen has moved on from: the student really did play it, and nothing
      // here depends on which take is in front of them now.
      void recordAnalyzedTake({
        report: r,
        source: "karaoke",
        piece: {
          key:
            typeof target === "string"
              ? `builtin:${target}`
              : target
                ? `${target.source}:${target.id}`
                : "own",
          title: title ?? null,
        },
        metadata: {
          mode: "live",
          a4: live.a4,
          expressive,
          lead_ms: lead ?? null,
          graded_notes: gradedNotes ?? null,
          partial: live.partial,
          bars: play?.sliceTag ?? null, // "bars 3–8" when a slice was practised
          tempo_bpm: r.tempo_bpm ?? null,
        },
      });
    } catch (e) {
      // Same rule for the failure: an error from the previous take's request has no
      // business appearing under the take now on screen.
      if (takeSeqRef.current === take) setReportError(e instanceof Error ? e.message : String(e));
    } finally {
      // …and it must not clear a "Analyzing…" that belongs to the newer take's request.
      if (takeSeqRef.current === take) setReportBusy(false);
    }
  }, [
    live.recordingUrl,
    live.a4,
    live.recordingLeadMs,
    live.partial,
    live.notes,
    play,
    target,
    title,
    analyzeScoreFile,
    expressive,
    refineRun,
  ]);

  // A new piece resets the part choice so last piece's pick can't leak in before
  // its parts load (playPart null = the server's default soloist).
  useEffect(() => {
    setParts([]);
    setDefaultPart(0);
    setPlayPart(null);
  }, [targetKey, suppliedTimeline]);

  useEffect(() => {
    // A fetcher (a library/built-in ref, or an uploaded file) owns parts + the graded
    // part's timeline; route the chosen part through it. `playPart == null` on first
    // load fetches the server's default soloist, whose index we bank as `defaultPart`.
    if (fetcher) {
      let cancelled = false;
      setLoading(true);
      setLoadError(null);
      setTimeline(null);
      live.stop();
      fetcher(playPart ?? undefined)
        .then((tl) => {
          if (cancelled) return;
          const playable = tl.notes.filter((n) => !n.is_rest);
          if (playable.length === 0) {
            setLoadError("This part has no playable notes (rests only).");
            return;
          }
          if (tl.parts && tl.parts.length) setParts(tl.parts);
          // The default soloist comes only from the un-parted first fetch: a parted
          // fetch echoes the REQUESTED part as `part_index`, not the default.
          if (playPart == null) setDefaultPart(defaultPlayPart(tl.parts ?? [], tl.part_index));
          setTimeline(
            timelineFromNotes(title, tl.tempo_bpm, tl.notes, tl.beats_per_measure, tl.pickup_beats),
          );
          // Seed the tempo control with the score's own marking — where nothing holds it
          // already: an assignment's tempo was here first and must win (tempoSeed.ts).
          setBpm((b) => seededBpm(b, tl.tempo_bpm));
        })
        .catch((e) => {
          if (cancelled) return;
          // An uploaded piece carries a pre-parsed default-part timeline — fall back
          // to it so a server hiccup / offline replay still plays (single-part, no
          // accompaniment extras) rather than erroring out.
          if (suppliedTimeline && playPart == null) {
            setTimeline(suppliedTimeline);
            setBpm((b) => seededBpm(b, suppliedTimeline.bpm));
          } else {
            setLoadError(e instanceof Error ? e.message : String(e));
          }
        })
        .finally(() => !cancelled && setLoading(false));
      return () => {
        cancelled = true;
      };
    }
    // No fetcher: a generated drill/scale supplied directly — single-line, no parts.
    if (suppliedTimeline) {
      live.stop();
      setLoading(false);
      setLoadError(null);
      setTimeline(suppliedTimeline);
      setBpm((b) => seededBpm(b, suppliedTimeline.bpm));
      return;
    }
    setTimeline(null);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, title, suppliedTimeline, playPart]);

  const noteCount = useMemo(
    () => play?.tl.notes.filter((n) => !n.isRest).length ?? 0,
    [play],
  );
  // The score's own tempo (timeline.bpm is never mutated — we override at start),
  // so the reset button can snap back to it.
  const scoreBpm = timeline ? Math.round(timeline.bpm) : null;

  // Where the full-screen sheet stands: mounted early so it is ready on the beat, kept
  // for the whole of a run whatever else has arrived, out of the way once the report has
  // the screen. See `stagePresence`.
  const stage = stagePresence({
    hasSheet: Boolean(musicXmlUrl || musicXml),
    running: active,
    stageOpen,
    hasReport: Boolean(fullReport),
  });

  // Tempo trainer: after a finished (non-partial) take, advise the next rung of
  // the slow-down-and-climb loop — cleared climbs, rough drops, close holds.
  const advice =
    live.phase === "done" && !live.partial && live.overall != null
      ? tempoAdvice(live.overall, bpm, scoreBpm)
      : null;

  return (
    <>
    <LivePlayView
      live={live}
      title={title}
      // "6 better than your last go" — the part of the result a beginner can
      // act on, since the absolute score docks every shaky note twice (pitch and
      // completeness) and barely moves.
      improvement={
        loggedRun && live.overall != null
          ? improvement(live.overall, runs, loggedRun.key, loggedRun.id)
          : null
      }
      wrapperClass={wrapperClass}
      // The take is played on the full-screen sheet, so bring the result back into view when
      // that closes.
      scrollToScoreOnDone={Boolean(musicXmlUrl || musicXml)}
      // One score on the screen, not two: once the deep report has graded this take its
      // number is THE number, and the live one shrinks to "quick score N, refined to M".
      supersededBy={fullReport ? fullReport.overall_score : null}
      // Same condition as the "Get full report" button below — while that button is on
      // offer, the live number is explicitly provisional. A bar-range slice is excluded:
      // the server grades the whole piece, so its number would replace this slice's with
      // one that counts every unplayed bar as missing (see the button's gate).
      refinable={Boolean(
        live.phase === "done" &&
          live.recordingUrl &&
          (target || analyzeScoreFile) &&
          serverGradesPlayedPart &&
          !play?.sliceTag,
      )}
      controls={
        <>
          {/* The sheet on the SETUP screen is now a preview — one line of music, at reading
              size, that opens the real thing. Reading (and playing) happens full screen on
              `PerformStage`, which is where a page of music can actually be a page. A preview
              never pays the whole-score layout, so the setup screen stays cheap while the
              engraving that matters warms up behind it.
              Once the deep report loads, both give way to the graded annotated sheet — no two
              sheets stacked. */}
          {(musicXmlUrl || musicXml) && !fullReport && !stageOnly && (
            <div className="play-notation">
              <Suspense
                fallback={
                  <div className="omr-status">
                    <span className="spinner" /> Loading notation…
                  </div>
                }
              >
                <ScoreView
                  musicXmlUrl={musicXml ? undefined : musicXmlUrl}
                  musicXml={musicXml}
                  previewOnly
                  onRequestFullscreen={() => setStageOpen(true)}
                />
              </Suspense>
            </div>
          )}

          {/* The screen a take is actually played on: the library reader, with the count-in and
              metronome over the page. Mounted as soon as there is a sheet (not on Play) so the
              engraving is ready on the beat, and never taken away mid-run — see `stagePresence`
              for both rules. */}
          {stage.mounted && (
            <PerformStage
              live={live}
              musicXmlUrl={musicXmlUrl}
              musicXml={musicXml}
              title={title}
              subtitle={play?.sliceTag ?? subtitle}
              scoreId={target ? markScoreId(target) : undefined}
              open={stage.open}
              onClose={closeStage}
              onPlay={pressPlay}
              canPlay={Boolean(timeline)}
              onScoreRecording={onScoreRecording}
              // The run's conditions, on the sheet they are about (see `StageControls`). They are
              // the same state the setup screen edits — one source, two places to reach it.
              controls={
                timeline && bpm !== null ? (
                  <StageControls
                    bpm={bpm}
                    scoreBpm={scoreBpm}
                    onBpm={setBpm}
                    barCount={barCount}
                    fromBar={fromBar}
                    toBar={toBar}
                    onClearSection={() => {
                      setFromBar(null);
                      setToBar(null);
                      setLoop(false);
                    }}
                    pick={sectionPick}
                    onPick={setSectionPick}
                    pendingFrom={pendingFrom}
                    loop={loop}
                    onLoop={setLoop}
                    settings={settings}
                    expressive={expressive}
                    onExpressive={onExpressiveChange}
                    panel={stagePanel}
                    onPanel={setStagePanel}
                  />
                ) : undefined
              }
              picking={sectionPick !== null}
              onPickBeat={pickBeat}
              sectionBeats={sectionBeats}
              // An open panel holds the bar up (it lives in it) and a tap on the page puts it away.
              pinChrome={stagePanel !== null}
              onDismiss={() => {
                setStagePanel(null);
                setSectionPick(null);
              }}
              // Follow the player on the notation. The current note's beat is mapped from the
              // (possibly sliced) play timeline back onto the full score via the slice offset.
              cursorBeat={
                active && play && live.index >= 0
                  ? play.lo + (play.tl.notes[live.index]?.beatStart ?? 0)
                  : null
              }
              // What this run will be — or why there isn't one. The sheet can be up before (or
              // without) its notes, and with no setup screen behind it this line is the only
              // place a failed load can say so.
              idleExtra={
                <span className="mono" style={{ fontSize: "0.78rem", opacity: 0.85 }}>
                  {loading
                    ? "Loading notes…"
                    : loadError
                      ? "Could not load this piece"
                      : `${noteCount} notes · ${bpm ?? (timeline ? Math.round(timeline.bpm) : "—")} bpm`}
                </span>
              }
            />
          )}
          {/* Setup ("the conditions" — tempo, practice bars, accompaniment). This whole page is
              the SETUP now: once a run starts it is covered by `PerformStage`, so there is
              nothing left to hide by hand.
              For a piece WITH a sheet this page no longer exists at all (`stageOnly`) — every
              control below is on the sheet's own bar instead. What is left here is the surface a
              generated drill still needs, which has no notation to dock anything to. */}
          {!stageOnly && (
          <div className="play-setup">
          {timeline && bpm !== null && (
            <TempoSlider bpm={bpm} onChange={setBpm} scoreBpm={scoreBpm} disabled={busy} />
          )}
          {timeline && barCount > 1 && (
            <div className="row" style={{ gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span className="hint">Practice bars</span>
              <input
                type="number"
                min={1}
                max={barCount}
                value={fromBar ?? ""}
                placeholder="1"
                disabled={busy}
                // Let the field go empty while editing (null = "from the start");
                // the played slice already clamps to [1, barCount], so there's no
                // need to fight the user's keystrokes. Tidy up on blur.
                onChange={(e) => setFromBar(e.target.value === "" ? null : Math.floor(Number(e.target.value)))}
                onBlur={() => setFromBar((b) => (b === null ? null : Math.max(1, Math.min(barCount, b))))}
                style={{ width: 64 }}
                aria-label="From bar"
              />
              <span className="hint">to</span>
              <input
                type="number"
                min={1}
                max={barCount}
                value={toBar ?? ""}
                placeholder={String(barCount)}
                disabled={busy}
                // Empty = "to the end"; clamp the played slice, not the keystroke.
                onChange={(e) => setToBar(e.target.value === "" ? null : Math.floor(Number(e.target.value)))}
                onBlur={() => setToBar((b) => (b === null ? null : Math.max(1, Math.min(barCount, b))))}
                style={{ width: 64 }}
                aria-label="To bar"
              />
              <label className="check" title="Play the selection again automatically when it ends">
                <input
                  type="checkbox"
                  checked={loop}
                  onChange={(e) => setLoop(e.target.checked)}
                  disabled={busy}
                />
                Loop
              </label>
            </div>
          )}
          {timeline && (
            <LiveSettingsBar
              settings={settings}
              disabled={busy}
              partChoice={partChoice}
            />
          )}
          </div>
          )}
          {/* Transport — stays put while performing (pinned to the bottom of the
              stage), so Play live / Reset / Stop & analyze are always reachable.
              `stageOnly` has its own on the sheet; this one would only be a second
              Play button behind it. */}
          {!stageOnly && (
          <div className="row play-transport" style={{ marginTop: 12, justifyContent: "space-between", gap: 8 }}>
            <span className="hint" style={{ flex: 1 }}>
              {loading
                ? "Loading notes…"
                : timeline
                  ? `${subtitle ? subtitle + " · " : ""}${noteCount} notes · ${bpm ?? Math.round(timeline.bpm)} bpm`
                  : loadError
                    ? "Could not load this piece"
                    : ""}
            </span>
            {active ? (
              <div className="row" style={{ gap: 8 }}>
                {/* Reset abandons the take; Stop & analyze keeps what was played
                    and scores just up to here. The latter only makes sense once
                    notes are actually sounding (not during the count-in). */}
                <button className="tonal" onClick={live.stop}>
                  Reset
                </button>
                {live.phase === "playing" && (
                  <button className="primary" onClick={live.finishHere}>
                    Stop &amp; analyze
                  </button>
                )}
              </div>
            ) : (
              <div className="row" style={{ gap: 8 }}>
                {/* Read the piece full screen without grading anything — the same sheet the
                    take is played on, just with nothing running on it yet. */}
                {(musicXmlUrl || musicXml) && (
                  <button className="tonal" onClick={() => setStageOpen(true)}>
                    Open the sheet
                  </button>
                )}
                <button className="primary" disabled={!timeline} onClick={pressPlay}>
                  Play live
                </button>
              </div>
            )}
          </div>
          )}
          {/* Post-run results (hear-your-take, full coaching report, annotated
              sheet). Hidden during a run; shown inline once it's done. */}
          <div className="play-results">
          {/* The take is over and the sheet has stepped aside for the report — this is the way
              back onto it for another go (there is no setup screen behind it to press Play on).
              After the deep report as well: the tempo coach's "Go again" is withheld for a
              partial take and a full-tempo clear, and then this is the only Play there is. */}
          {stageOnly && live.phase === "done" && (
            <div className="row" style={{ gap: 8, marginBottom: 8, justifyContent: "flex-end" }}>
              <button className="tonal" onClick={() => setStageOpen(true)}>
                Back to the sheet
              </button>
            </div>
          )}
          {advice && bpm != null && (
            <div
              className="row"
              role="status"
              style={{ gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}
            >
              <span className="hint" style={{ flex: 1, margin: 0 }}>
                {advice.kind === "climb" && `Cleared at ${bpm} bpm — ready for ${advice.bpm}?`}
                {advice.kind === "drop" && `Rough at ${bpm} bpm — steady it at ${advice.bpm}.`}
                {advice.kind === "hold" && `Close at ${bpm} bpm — one more at this tempo.`}
                {advice.kind === "summit" && "Cleared at full tempo — this piece is yours."}
              </span>
              {advice.kind !== "summit" && (
                <button
                  className="tonal"
                  onClick={() => {
                    setBpm(advice.bpm);
                    if (!play) return;
                    setStageOpen(true);
                    startRun({ ...play.tl, bpm: advice.bpm });
                  }}
                >
                  Go again at {advice.bpm}
                </button>
              )}
            </div>
          )}
          {/* Before the report: a quick "hear yourself" player. Once the report
              loads, the player moves down to sit just above the annotated sheet
              (and drives its cursor) — see the fullReport block below. */}
          {live.phase === "done" && live.recordingUrl && !fullReport && (
            <RecordingPlayer url={live.recordingUrl} label="Hear your take" exportName={title} />
          )}
          {/* Class homework is turned in from here: this take's recording goes to
              the teacher together with the score it just earned. Renders nothing
              unless the student opened this piece from an assignment. */}
          {live.phase === "done" && <HomeworkTurnIn recordingUrl={live.recordingUrl} />}
          {/* The deep report (tendency, vibrato, weakest bars, annotated sheet) is
              available for any finished take — including one stopped early via
              "Stop & analyze". A partial full-piece take grades only the notes
              reached (the unplayed tail is excluded, matching the live score). */}
          {live.phase === "done" &&
            live.recordingUrl &&
            (target || analyzeScoreFile) &&
            serverGradesPlayedPart &&
            !play?.sliceTag &&
            !fullReport && (
              <div className="row" style={{ marginTop: 8, gap: 8, alignItems: "center" }}>
                <button className="tonal" onClick={() => void getFullReport()} disabled={reportBusy}>
                  {reportBusy ? "Analyzing…" : "Get full report"}
                </button>
                <span className="hint" style={{ flex: 1 }}>
                  Send this take to the server engine for the deep report — tendency, vibrato,
                  weakest bars, annotated sheet.
                  {live.partial && " Stopped early — only the notes you played are graded."}
                </span>
              </div>
            )}
          {/* The server deep report has no bar-range parameter — it grades the whole
              piece — so it's withheld for a section take, which would otherwise be
              graded against every unplayed bar and count them all as missing, then
              REPLACE this slice's history score with that far lower number. The
              on-device live score above already graded just the bars played. */}
          {live.phase === "done" &&
            live.recordingUrl &&
            (target || analyzeScoreFile) &&
            serverGradesPlayedPart &&
            play?.sliceTag &&
            !fullReport && (
              <span className="hint" style={{ display: "block", marginTop: 8 }}>
                The full server report grades the whole piece — clear the section first.
              </span>
            )}
          {/* The server deep report has no part parameter — it grades the default
              soloist — so it's withheld while a NON-default part is played. The
              on-device live score above already graded the chosen part correctly. */}
          {live.phase === "done" &&
            live.recordingUrl &&
            (target || analyzeScoreFile) &&
            !serverGradesPlayedPart &&
            !fullReport && (
              <span className="hint" style={{ display: "block", marginTop: 8 }}>
                The full server report grades the default part — switch "You play" back to it for
                the deep report.
              </span>
            )}
          {reportError && <p className="status-bad">{reportError}</p>}
          {fullReport && (
            <>
              <div className="score-summary">
                <span className="big-score">{fullReport.overall_score}</span>
                <span className="hint">
                  / 100 &nbsp;·&nbsp; pitch {fullReport.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                  {fullReport.rhythm_score ?? "n/a"}
                  {/* Where the number moved, and from what. A score that changed
                      under the player without a word reads as a bug; a score
                      that says it was refined reads as the app doing its job. */}
                  {live.overall != null && live.overall !== fullReport.overall_score && (
                    <> &nbsp;·&nbsp; refined from your quick score of {live.overall}</>
                  )}
                </span>
              </div>
              {live.overall != null && live.overall !== fullReport.overall_score && (
                <p className="hint" style={{ margin: "4px 0 0" }}>
                  The server re-graded your whole recording, so this is the score that counts —
                  it's the one saved to your history.
                </p>
              )}
              <ReportSummary report={fullReport} />
              {fullReport.analysis && <PracticePlan analysis={fullReport.analysis} />}
              {/* Player sits between the plan and the sheet, and drives the sheet's
                  playback cursor as it plays. */}
              {live.recordingUrl && (
                <RecordingPlayer
                  url={live.recordingUrl}
                  label="Hear your take"
                  exportName={title}
                  onProgress={(t, _dur, playing) =>
                    setPlaybackBeat(playing || t > 0.05 ? playbackBeatFromTime(t) : null)
                  }
                />
              )}
              {(musicXml || musicXmlUrl) && (
                <Suspense
                  fallback={
                    <div className="omr-status">
                      <span className="spinner" /> Loading annotated sheet…
                    </div>
                  }
                >
                  <AnnotatedScore
                    musicXml={musicXml}
                    musicXmlUrl={musicXml ? undefined : musicXmlUrl}
                    notes={fullReport.notes}
                    cursorBeat={playbackBeat}
                    exportName={title}
                    confidenceCalibrated={fullReport.analysis?.confidence_calibrated}
                  />
                </Suspense>
              )}
              <details className="note-list-details">
                <summary>Show every note</summary>
                <ReportNotes notes={fullReport.notes} />
              </details>
            </>
          )}
          </div>
        </>
      }
      // Errors only — the "how Play live works" blurb is gone.
      hint={loadError ? <span className="status-bad">{loadError}</span> : undefined}
    />
    {tuneGate.pending && <TuneCheckOverlay gate={tuneGate} />}
    </>
  );
}
