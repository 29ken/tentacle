import { useCallback, useRef, useState } from "react";
import { usePitch } from "../pitch/usePitch.ts";
import { type NoteReading } from "../pitch/notes.ts";
import { centsCredit, centsToTarget, gradeCents, type Grade } from "../scoring/grade.ts";
import {
  startAccompaniment,
  DEFAULT_ACCOMPANIMENT,
  type AccompanimentHandle,
  type AccompanimentOptions,
} from "./accompaniment.ts";
import { useLatency } from "./useLatency.ts";
import { summarizeCents } from "./liveMetrics.ts";
import { targetHzFor, type PlayTimeline } from "./timeline.ts";

const COUNT_IN_BEATS = 4;

export type LivePhase = "idle" | "countin" | "playing" | "done";

/** Grade of a single timeline slot. "rest" = not played, excluded from the score. */
export type LiveGrade = Grade | "missing" | "rest" | null;

export interface LiveNoteState {
  note: string;
  isRest: boolean;
  grade: LiveGrade; // null = not yet reached
  cents: number | null;
  /** Peak-to-peak vibrato swing measured for this note, cents (null = not played). */
  extentCents: number | null;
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
  liveCents: number | null;
  overall: number | null;
  tone: LiveTone | null;
  a4: number;
}

export interface UseLiveScore extends LiveScoreState {
  status: string;
  error: string | null;
  /** Object URL of the just-played take, for hear-yourself-back (null until a run ends). */
  recordingUrl: string | null;
  setA4: (hz: number) => void;
  /** Begin a graded play-along. `accompaniment` controls what sounds while you play;
   *  `expressive` forgives sharp leading/high notes for advanced players. */
  start: (
    timeline: PlayTimeline,
    opts?: { accompaniment?: AccompanimentOptions; expressive?: boolean },
  ) => Promise<void>;
  stop: () => void;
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

export function useLiveScore(): UseLiveScore {
  const timelineRef = useRef<PlayTimeline | null>(null);
  const beatMsRef = useRef(750);
  const pieceStartPerfRef = useRef(0); // performance.now() of beat 0 (top of piece)
  const indexRef = useRef(-1);
  const targetHzRef = useRef(0); // 0 = rest or in a gap → readings aren't graded
  const bufRef = useRef<number[]>([]); // cents readings for the current note
  const steadyRef = useRef<number[]>([]); // per-note within-note steadiness (cents)
  const expressiveRef = useRef(false); // forgive sharp leading/high notes when set
  const rafRef = useRef<number | null>(null);
  const accRef = useRef<AccompanimentHandle | null>(null);
  const a4Ref = useRef(442);

  // Per-device mic-capture latency (from calibration). Readings arrive this many ms
  // after the sound was made, so we shift the grading clock back by it — a reading
  // received now is graded against the note that was sounding `latency` ago. 0 (un-
  // calibrated) leaves behaviour identical to before.
  const latencyMs = useLatency((s) => s.inputMs);
  const latencyMsRef = useRef(0);
  latencyMsRef.current = latencyMs;

  const [state, setState] = useState<LiveScoreState>({
    phase: "idle",
    countdown: 0,
    index: -1,
    notes: [],
    liveCents: null,
    overall: null,
    tone: null,
    a4: 442,
  });
  const notesRef = useRef<LiveNoteState[]>([]);

  const sync = useCallback((patch: Partial<LiveScoreState>) => {
    setState((s) => ({ ...s, ...patch }));
  }, []);

  const onReading = useCallback((r: NoteReading | null) => {
    if (!r || targetHzRef.current <= 0) return;
    const cents = centsToTarget(r.hz, targetHzRef.current);
    bufRef.current.push(cents);
    sync({ liveCents: cents });
  }, [sync]);

  const pitch = usePitch({ onReading, record: true });
  a4Ref.current = pitch.a4;
  const stopPitch = pitch.stop;

  const finalizeNote = useCallback((i: number) => {
    const tl = timelineRef.current;
    if (!tl || i < 0 || i >= notesRef.current.length) return;
    const summary = summarizeCents(bufRef.current);
    if (tl.notes[i].isRest) {
      notesRef.current[i] = { ...notesRef.current[i], grade: "rest", cents: null, extentCents: null };
    } else if (summary === null) {
      notesRef.current[i] = { ...notesRef.current[i], grade: "missing", cents: null, extentCents: null };
    } else {
      // Grade the vibrato CENTRE (trimmed median) — a wide but centred vibrato
      // shouldn't be marked out of tune. Extent/steadiness are kept for the readout.
      // Expressive mode forgives sharp leading/high notes via the per-note bonus.
      const cur = tl.notes[i];
      const targetHz = targetHzFor(cur, a4Ref.current);
      notesRef.current[i] = {
        ...notesRef.current[i],
        grade: gradeCents(summary.center, targetHz, expressiveRef.current, cur.expressiveBonus ?? 0),
        cents: summary.center,
        extentCents: summary.extentCents,
      };
      steadyRef.current[i] = summary.steadinessCents;
    }
    bufRef.current = [];
  }, []);

  const finish = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    targetHzRef.current = 0;
    const tl = timelineRef.current;
    const graded = notesRef.current.map((n, i) => ({ n, i })).filter((x) => x.n.cents !== null);
    const overall = graded.length
      ? Math.round(
          (graded.reduce((s, { n, i }) => {
            const note = tl?.notes[i];
            const targetHz = note ? targetHzFor(note, a4Ref.current) : undefined;
            return s + centsCredit(n.cents!, targetHz, expressiveRef.current, note?.expressiveBonus ?? 0);
          }, 0) /
            graded.length) *
            10,
        ) / 10
      : 0;
    const tone = computeTone(notesRef.current, steadyRef.current);
    timelineRef.current = null;
    stopPitch();
    accRef.current?.dispose();
    accRef.current = null;
    sync({ phase: "done", overall, tone, notes: [...notesRef.current], liveCents: null });
  }, [stopPitch, sync]);

  const tick = useCallback(() => {
    const tl = timelineRef.current;
    if (!tl) return;
    const beatMs = beatMsRef.current;
    // Shift the grading clock back by the measured mic-capture latency.
    const elapsedMs = performance.now() - pieceStartPerfRef.current - latencyMsRef.current;

    if (elapsedMs < 0) {
      const beatsLeft = Math.ceil(-elapsedMs / beatMs);
      sync({ phase: "countin", countdown: beatsLeft });
      rafRef.current = requestAnimationFrame(tick);
      return;
    }

    const elapsedBeats = elapsedMs / beatMs;
    if (elapsedBeats >= tl.totalBeats) {
      finalizeNote(indexRef.current);
      finish();
      return;
    }

    // Advance to the latest note that has already started.
    let i = indexRef.current;
    while (i + 1 < tl.notes.length && tl.notes[i + 1].beatStart <= elapsedBeats) i++;
    if (i !== indexRef.current) {
      finalizeNote(indexRef.current);
      indexRef.current = i;
      if (i >= 0 && !tl.notes[i].isRest) {
        notesRef.current[i] = { ...notesRef.current[i], grade: null };
      }
      sync({ phase: "playing", index: i, countdown: 0, notes: [...notesRef.current], liveCents: null });
    }

    // Only grade while we're *inside* the current note's window (not a trailing gap).
    const cur = i >= 0 ? tl.notes[i] : null;
    const within = cur != null && elapsedBeats < cur.beatStart + cur.durationBeats;
    targetHzRef.current = within && cur && !cur.isRest ? targetHzFor(cur, a4Ref.current) : 0;

    rafRef.current = requestAnimationFrame(tick);
  }, [finalizeNote, finish, sync]);

  const start = useCallback(
    async (
      timeline: PlayTimeline,
      opts?: { accompaniment?: AccompanimentOptions; expressive?: boolean },
    ) => {
      timelineRef.current = timeline;
      expressiveRef.current = opts?.expressive ?? false;
      beatMsRef.current = 60000 / timeline.bpm;
      indexRef.current = -1;
      targetHzRef.current = 0;
      bufRef.current = [];
      steadyRef.current = [];
      notesRef.current = timeline.notes.map((n) => ({
        note: n.display,
        isRest: n.isRest,
        grade: null,
        cents: null,
        extentCents: null,
      }));
      setState({
        phase: "countin",
        countdown: COUNT_IN_BEATS,
        index: -1,
        notes: [...notesRef.current],
        liveCents: null,
        overall: null,
        tone: null,
        a4: pitch.a4,
      });

      await pitch.start();

      // The accompaniment owns the master clock: it schedules the count-in +
      // metronome (and any melody/drone guide) on one AudioContext and hands back
      // the performance.now() time of beat 0, which the scorer anchors to.
      const acc = startAccompaniment(timeline, {
        bpm: timeline.bpm,
        a4: pitch.a4,
        countInBeats: COUNT_IN_BEATS,
        options: opts?.accompaniment ?? DEFAULT_ACCOMPANIMENT,
      });
      accRef.current = acc;
      pieceStartPerfRef.current = acc.beatZeroPerf;

      rafRef.current = requestAnimationFrame(tick);
    },
    [pitch, tick],
  );

  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    timelineRef.current = null;
    targetHzRef.current = 0;
    pitch.stop();
    accRef.current?.dispose();
    accRef.current = null;
    sync({ phase: "idle", index: -1, liveCents: null, countdown: 0 });
  }, [pitch, sync]);

  return {
    ...state,
    a4: pitch.a4,
    status: pitch.status,
    error: pitch.error,
    recordingUrl: pitch.recordingUrl,
    setA4: pitch.setA4,
    start,
    stop,
  };
}
