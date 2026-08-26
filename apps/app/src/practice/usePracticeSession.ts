import { useCallback, useRef, useState } from "react";
import { usePitch } from "../pitch/usePitch.ts";
import { hzFromName, type NoteReading } from "../pitch/notes.ts";
import { centsToTarget, gradeCents, type Grade } from "../scoring/grade.ts";
import type { Drill } from "./drills.ts";
import { track } from "../analytics/track.ts";

/** Hold within ±YELLOW this long (ms) to "land" a scale note and advance. */
const DWELL_MS = 350;
/** Sustain drills require staying within ±GREEN continuously. */
type Phase = "idle" | "running" | "done";

export interface NoteOutcome {
  note: string;
  bestCents: number | null;
  grade: Grade | "missing";
}

export interface PracticeState {
  phase: Phase;
  index: number;
  total: number;
  currentNote: string | null;
  liveCents: number | null;
  liveGrade: Grade | null;
  /** 0–1 progress toward landing the current note (sustain hold or dwell). */
  holdProgress: number;
  outcomes: NoteOutcome[];
  a4: number;
}

export interface UsePracticeSession extends PracticeState {
  status: string;
  error: string | null;
  setA4: (hz: number) => void;
  start: (drill: Drill) => Promise<void>;
  stop: () => void;
}

/** Longest gap one reading may bank as practice time. Readings land ~21ms apart,
 *  so a gap past this means frames STOPPED arriving (backgrounding, GC, a stalled
 *  worklet) and we did not observe the player through it — without the clamp the
 *  whole stall was added at once and a two-second hold "completed" on the single
 *  in-tune frame that followed it. */
const MAX_FRAME_MS = 250;

export function usePracticeSession(): UsePracticeSession {
  const drillRef = useRef<Drill | null>(null);
  const indexRef = useRef(0);
  const targetHzRef = useRef(0);
  const bestAbsRef = useRef<number>(Infinity);
  const bestSignedRef = useRef<number | null>(null);
  const accumMsRef = useRef(0); // dwell (sequence) or green-streak (sustain)
  const lastTRef = useRef<number | null>(null);
  const outcomesRef = useRef<NoteOutcome[]>([]);

  const [state, setState] = useState<PracticeState>({
    phase: "idle",
    index: 0,
    total: 0,
    currentNote: null,
    liveCents: null,
    liveGrade: null,
    holdProgress: 0,
    outcomes: [],
    a4: 440,
  });

  const sync = useCallback((patch: Partial<PracticeState>) => {
    setState((s) => ({ ...s, ...patch }));
  }, []);

  const goalMs = useCallback((): number => {
    const d = drillRef.current!;
    return d.kind === "sustain" ? (d.holdSeconds ?? 5) * 1000 : DWELL_MS;
  }, []);

  const a4Ref = useRef(440);

  const beginNote = useCallback((i: number) => {
    const d = drillRef.current!;
    indexRef.current = i;
    targetHzRef.current = hzFromName(d.notes[Math.min(i, d.notes.length - 1)], a4Ref.current);
    bestAbsRef.current = Infinity;
    bestSignedRef.current = null;
    accumMsRef.current = 0;
    lastTRef.current = null;
  }, []);

  const finalizeCurrent = useCallback(() => {
    const d = drillRef.current!;
    const note = d.notes[indexRef.current];
    const best = bestSignedRef.current;
    outcomesRef.current = [
      ...outcomesRef.current,
      {
        note,
        bestCents: best === null ? null : Math.round(best * 10) / 10,
        grade: best === null ? "missing" : gradeCents(best),
      },
    ];
  }, []);

  const onReading = useCallback(
    (r: NoteReading | null) => {
      if (drillRef.current === null) return;
      const d = drillRef.current;
      const now = performance.now();
      const dt =
        lastTRef.current === null ? 0 : Math.min(now - lastTRef.current, MAX_FRAME_MS);
      lastTRef.current = now;

      if (!r) {
        // Lost the signal: sustain streak breaks; dwell pauses.
        if (d.kind === "sustain") accumMsRef.current = 0;
        sync({ liveCents: null, liveGrade: null, holdProgress: accumMsRef.current / goalMs() });
        return;
      }

      const cents = centsToTarget(r.hz, targetHzRef.current);
      const grade = gradeCents(cents);
      if (Math.abs(cents) < bestAbsRef.current) {
        bestAbsRef.current = Math.abs(cents);
        bestSignedRef.current = cents;
      }

      const inTune = d.kind === "sustain" ? grade === "green" : grade !== "red";
      if (inTune) accumMsRef.current += dt;
      else if (d.kind === "sustain") accumMsRef.current = 0; // continuous hold required

      const goal = goalMs();
      if (accumMsRef.current >= goal) {
        finalizeCurrent();
        const next = indexRef.current + 1;
        const isSustain = d.kind === "sustain";
        if (isSustain || next >= d.notes.length) {
          drillRef.current = null;
          sync({
            phase: "done",
            liveCents: cents,
            liveGrade: grade,
            holdProgress: 1,
            outcomes: outcomesRef.current,
            index: indexRef.current,
          });
          stopPitch();
          return;
        }
        beginNote(next);
        sync({
          index: next,
          currentNote: d.notes[next],
          liveCents: null,
          liveGrade: null,
          holdProgress: 0,
          outcomes: outcomesRef.current,
        });
        return;
      }

      sync({ liveCents: cents, liveGrade: grade, holdProgress: accumMsRef.current / goal });
    },
    [beginNote, finalizeCurrent, goalMs, sync],
  );

  const pitch = usePitch({ onReading });
  // Keep a4 ref in sync so target frequencies follow the selected reference.
  a4Ref.current = pitch.a4;

  const stopPitch = pitch.stop;

  const start = useCallback(
    async (drill: Drill) => {
      drillRef.current = drill;
      outcomesRef.current = [];
      beginNote(0);
      setState({
        phase: "running",
        index: 0,
        total: drill.notes.length,
        currentNote: drill.notes[0],
        liveCents: null,
        liveGrade: null,
        holdProgress: 0,
        outcomes: [],
        a4: pitch.a4,
      });
      track("practice_started", { kind: drill.kind });
      await pitch.start();
    },
    [beginNote, pitch],
  );

  const stop = useCallback(() => {
    drillRef.current = null;
    pitch.stop();
    sync({ phase: "idle", liveCents: null, liveGrade: null, holdProgress: 0 });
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
