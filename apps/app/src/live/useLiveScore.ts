import { useCallback, useRef, useState } from "react";
import { usePitch } from "../pitch/usePitch.ts";
import { hzFromName, type NoteReading } from "../pitch/notes.ts";
import { centsCredit, centsToTarget, gradeCents, type Grade } from "../scoring/grade.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";

const COUNT_IN_BEATS = 4;

export type LivePhase = "idle" | "countin" | "playing" | "done";

/** Grade of a single timeline slot. "rest" = not played, excluded from the score. */
export type LiveGrade = Grade | "missing" | "rest" | null;

export interface LiveNoteState {
  note: string;
  isRest: boolean;
  grade: LiveGrade; // null = not yet reached
  cents: number | null;
}

export interface LiveScoreState {
  phase: LivePhase;
  countdown: number;
  index: number;
  notes: LiveNoteState[];
  liveCents: number | null;
  overall: number | null;
  a4: number;
}

export interface UseLiveScore extends LiveScoreState {
  status: string;
  error: string | null;
  setA4: (hz: number) => void;
  start: (timeline: PlayTimeline) => Promise<void>;
  stop: () => void;
}

/** Ideal frequency for a timeline note at the player's chosen A4. */
function targetHzFor(n: TimelineNote, a4: number): number {
  if (n.isRest) return 0;
  // Library/built-in pieces carry a 440-referenced target_hz (robust to flats
  // like "B-4" and microtones); scale it to the chosen A4. Drills fall back to
  // parsing the scientific note name.
  return n.targetHz440 != null ? n.targetHz440 * (a4 / 440) : hzFromName(n.name, a4);
}

function scheduleClick(ctx: AudioContext, when: number, accent: boolean) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1320 : 880;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, when + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

export function useLiveScore(): UseLiveScore {
  const timelineRef = useRef<PlayTimeline | null>(null);
  const beatMsRef = useRef(750);
  const pieceStartPerfRef = useRef(0); // performance.now() of beat 0 (top of piece)
  const indexRef = useRef(-1);
  const targetHzRef = useRef(0); // 0 = rest or in a gap → readings aren't graded
  const bufRef = useRef<number[]>([]); // cents readings for the current note
  const rafRef = useRef<number | null>(null);
  const metroRef = useRef<AudioContext | null>(null);
  const a4Ref = useRef(440);

  const [state, setState] = useState<LiveScoreState>({
    phase: "idle",
    countdown: 0,
    index: -1,
    notes: [],
    liveCents: null,
    overall: null,
    a4: 440,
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

  const pitch = usePitch({ onReading });
  a4Ref.current = pitch.a4;
  const stopPitch = pitch.stop;

  const finalizeNote = useCallback((i: number) => {
    const tl = timelineRef.current;
    if (!tl || i < 0 || i >= notesRef.current.length) return;
    const buf = bufRef.current;
    if (tl.notes[i].isRest) {
      notesRef.current[i] = { ...notesRef.current[i], grade: "rest", cents: null };
    } else if (buf.length === 0) {
      notesRef.current[i] = { ...notesRef.current[i], grade: "missing", cents: null };
    } else {
      const sorted = [...buf].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      notesRef.current[i] = {
        ...notesRef.current[i],
        grade: gradeCents(median),
        cents: Math.round(median * 10) / 10,
      };
    }
    bufRef.current = [];
  }, []);

  const finish = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    targetHzRef.current = 0;
    const graded = notesRef.current.filter((n) => n.cents !== null);
    const overall = graded.length
      ? Math.round((graded.reduce((s, n) => s + centsCredit(n.cents!), 0) / graded.length) * 10) / 10
      : 0;
    timelineRef.current = null;
    stopPitch();
    void metroRef.current?.close();
    metroRef.current = null;
    sync({ phase: "done", overall, notes: [...notesRef.current], liveCents: null });
  }, [stopPitch, sync]);

  const tick = useCallback(() => {
    const tl = timelineRef.current;
    if (!tl) return;
    const beatMs = beatMsRef.current;
    const elapsedMs = performance.now() - pieceStartPerfRef.current;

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
    async (timeline: PlayTimeline) => {
      timelineRef.current = timeline;
      beatMsRef.current = 60000 / timeline.bpm;
      indexRef.current = -1;
      targetHzRef.current = 0;
      bufRef.current = [];
      notesRef.current = timeline.notes.map((n) => ({
        note: n.display,
        isRest: n.isRest,
        grade: null,
        cents: null,
      }));
      setState({
        phase: "countin",
        countdown: COUNT_IN_BEATS,
        index: -1,
        notes: [...notesRef.current],
        liveCents: null,
        overall: null,
        a4: pitch.a4,
      });

      await pitch.start();

      // Schedule the metronome (count-in + one click per beat) on its own ctx.
      const mctx = new AudioContext();
      metroRef.current = mctx;
      const beatSec = beatMsRef.current / 1000;
      const lead = 0.15;
      const audio0 = mctx.currentTime + lead;
      const pieceBeats = Math.ceil(timeline.totalBeats);
      const totalBeats = COUNT_IN_BEATS + pieceBeats;
      for (let b = 0; b < totalBeats; b++) {
        scheduleClick(mctx, audio0 + b * beatSec, b % 4 === 0);
      }
      // Beat 0 (top of the piece) in performance.now() terms.
      const pieceAudioStart = audio0 + COUNT_IN_BEATS * beatSec;
      pieceStartPerfRef.current = performance.now() + (pieceAudioStart - mctx.currentTime) * 1000;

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
    void metroRef.current?.close();
    metroRef.current = null;
    sync({ phase: "idle", index: -1, liveCents: null, countdown: 0 });
  }, [pitch, sync]);

  return {
    ...state,
    a4: pitch.a4,
    status: pitch.status,
    error: pitch.error,
    setA4: pitch.setA4,
    start,
    stop,
  };
}
