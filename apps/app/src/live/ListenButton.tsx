import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { type AnalyzeTarget, type ScorePart } from "../api/client.ts";
import { useOnSilent } from "../audio/silentModeNote.tsx";
import { useA4 } from "../state/useA4.ts";
import { resumeSharedAudio } from "./audioContext.ts";
import { fetchListenTimeline } from "./listenParts.ts";
import { playMelody, type MelodyHandle, type SampleBank } from "./melodyPlayer.ts";
import { loadSamples, type SampleInstrument } from "./sampler.ts";
import { type PlayTimeline } from "./timeline.ts";

/** Imperative control — lets a host seek ("drag the line, start where it landed"). */
export interface ListenHandle {
  /** (Re)start the preview from a NOTATION beat ("play from this bar" — with repeats it
   *  lands on the first pass through it); starts playback if stopped. */
  playFrom(beat: number): void;
  /** (Re)start from an elapsed-seconds position on the PERFORMANCE clock ("jump to this
   *  moment" — repeats expanded, so it can land in the second pass). For a time scrubber. */
  playFromSeconds(sec: number): void;
  stop(): void;
}

interface ListenButtonProps {
  /** Ready-made timeline (e.g. a generated scale, or one already fetched). */
  timeline?: PlayTimeline | null;
  /** …or a built-in/library piece to fetch on first press (cached after). */
  target?: AnalyzeTarget | null;
  /** Title for a fetched timeline (display only). */
  title?: string;
  /** Single-tempo override; defaults to the timeline's own bpm. Ignored when
   *  `tempoMap` is set. */
  bpm?: number;
  /** Per-section tempo override `[beat, bpm]` for a piece with mid-piece tempo
   *  changes (the host's slider values). Takes precedence over `bpm`. */
  tempoMap?: [number, number][];
  /** Tuning override; defaults to the shared persisted A4 (state/useA4), so
   *  previews sound at the same reference the player is graded against. */
  a4?: number;
  /** Idle button text; defaults to "Listen". Set "Play" when a host (e.g. the
   *  Library detail's Listen panel) owns the "Listen" disclosure separately. */
  label?: string;
  disabled?: boolean;
  /** Fires with the sounding note's timeline index (-1 when stopped) — for a moving highlight. */
  onIndex?: (index: number) => void;
  /** Fires ~30×/s with the NOTATION beat now sounding (null when stopped) — drives a score
   *  cursor. Continuous rather than per note, so the cursor keeps moving THROUGH a long note
   *  onto whatever the score writes next — the far side of a tie above all. This JUMPS BACK
   *  on a repeat (the cursor belongs at the repeated bar); for elapsed time, which must not
   *  go back, use `onTime`. */
  onBeat?: (beat: number | null) => void;
  /** Fires ~30×/s with elapsed seconds on the performance clock (repeats expanded) — drives
   *  a transport's elapsed time / scrubber. Monotonic and smooth (read off the audio clock). */
  onTime?: (sec: number) => void;
  /** Fires when playback starts/stops — lets the parent gate other controls. */
  onPlayingChange?: (playing: boolean) => void;
  /** Fires once when a `target` piece's timeline is fetched — e.g. to seed a tempo slider. */
  onTimeline?: (tl: PlayTimeline) => void;
  /** Which instrument parts to sound, by index. Omit (the default) to play the WHOLE
   *  score — every part at once. Pass a subset to isolate instruments (e.g. just the
   *  left hand, or just the violin). An empty array is treated as "all". */
  parts?: number[];
  /** Fires once per piece with its selectable parts — lets a host render a part picker
   *  without fetching the score itself. Single-part pieces report one entry. */
  onParts?: (parts: ScorePart[]) => void;
}

/**
 * "Listen" — synthesized preview of a score's melody (see melodyPlayer.ts).
 * Listen-only by design: no mic, no scoring. Reused anywhere a MusicXML piece
 * shows (Library detail, Score tab, Scales, play-along). The optional ref exposes
 * `playFrom(beat)` so a notation cursor can seek playback.
 */
export const ListenButton = forwardRef<ListenHandle, ListenButtonProps>(function ListenButton(
  { timeline, target, title = "", bpm, tempoMap, a4, label = "Listen", disabled, onIndex, onBeat, onTime, onPlayingChange, onTimeline, parts, onParts },
  ref,
) {
  const sharedA4 = useA4((s) => s.a4);
  const effectiveA4 = a4 ?? sharedA4;
  const handleRef = useRef<MelodyHandle | null>(null);
  const cacheRef = useRef<PlayTimeline | null>(null); // fetched-timeline cache
  const [playing, setPlayingState] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The preview output is gated by the ring/silent switch (audio/silentGate.ts), so
  // on silent it is muted — flag that while playing so silence reads as intentional.
  const onSilent = useOnSilent();

  // Latest callbacks via refs so effects don't churn on parent re-renders.
  const onIndexRef = useRef(onIndex);
  onIndexRef.current = onIndex;
  const onBeatRef = useRef(onBeat);
  onBeatRef.current = onBeat;
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  const onPlayingRef = useRef(onPlayingChange);
  onPlayingRef.current = onPlayingChange;
  const onTimelineRef = useRef(onTimeline);
  onTimelineRef.current = onTimeline;
  const onPartsRef = useRef(onParts);
  onPartsRef.current = onParts;

  // True while mounted. play() is async: a seek-tap (or first Listen press) awaits
  // a timeline fetch before it can start audio. If the view unmounts during that
  // await, the unmount cleanup below runs while handleRef is still null (playMelody
  // hasn't been called yet), so it stops nothing — then the fetch resolves and
  // playMelody starts audio on a dead component that nothing can ever stop (it keeps
  // sounding after you leave the tab). Guarding on this after the await prevents it.
  const aliveRef = useRef(true);
  const genRef = useRef(0); // newest play() wins (see play())
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const setPlaying = (p: boolean) => {
    setPlayingState(p);
    onPlayingRef.current?.(p);
    if (!p) {
      onIndexRef.current?.(-1);
      onBeatRef.current?.(null);
    }
  };

  const stop = () => {
    handleRef.current?.stop();
    handleRef.current = null;
    setPlaying(false);
  };

  const pieceKey = target
    ? typeof target === "string"
      ? target
      : `${target.source}:${target.id}`
    : "";

  // Which parts we're sounding — a stable key so re-renders don't churn the cache.
  const partsKey = parts?.length ? [...parts].sort((a, b) => a - b).join(",") : "all";

  // Stop playback and drop the cache when the piece (or the chosen parts) changes, or we
  // unmount — the merged timeline is only valid for one selection.
  useEffect(() => {
    cacheRef.current = null;
    return () => {
      handleRef.current?.stop();
      handleRef.current = null;
      setPlayingState(false);
      onPlayingRef.current?.(false);
      onIndexRef.current?.(-1);
      onBeatRef.current?.(null);
    };
  }, [pieceKey, timeline, partsKey]);

  /** `from` is either a notation beat ("play from this bar") or an elapsed second on the
   *  performance clock ("jump to this moment"); the player resolves whichever is given. */
  const play = async (from: { beat?: number; sec?: number } = { beat: 0 }) => {
    // Generation guard: playFrom() (the score cursor / transport scrubber) isn't gated by
    // `loading`, so two quick seeks can both await a timeline fetch. Whichever resolves
    // LAST used to win — discarding the user's most recent seek. Only the newest play()
    // may start audio.
    const gen = ++genRef.current;
    setError(null);
    // Resume the shared context NOW, synchronously inside the user's tap: mobile
    // browsers only let a context make sound when it was resumed during a gesture,
    // and the timeline fetch below consumes the gesture. One reused context (not a
    // fresh one per press/seek) avoids iOS's silent/garbled context-limit failure.
    const ctx = resumeSharedAudio();
    if (!ctx) {
      setError("Audio isn't available on this device.");
      return;
    }
    // Everything that has to be in hand before a note can sound: the timeline, and the
    // recordings to sound it with. Both under ONE loading flag — flipping it per step made
    // the button flicker "Loading…" → "Listen" → "Loading…" on a first press.
    let tl = timeline ?? cacheRef.current;
    const bank: SampleBank = {};
    setLoading(true);
    try {
      if (!tl && target) {
        const got = await fetchListenTimeline(target, title, parts);
        tl = got.timeline;
        cacheRef.current = tl;
        onPartsRef.current?.(got.parts);
        onTimelineRef.current?.(tl);
      }
      if (!tl) return;

      // Real recordings for whatever instruments this piece uses, fetched BEFORE playback so
      // the opening notes aren't synth while the samples are still arriving (they're cached
      // after the first load, so this is only ever slow once). Best-effort: a grid that can't
      // be had just means those notes fall back to the synth, which is what happens offline.
      //
      // Only notes that NAME an instrument are sampled — see gridFor(). A generated scale or
      // drill names none and must keep the sound it has always had.
      const needed = new Set<SampleInstrument>();
      for (const n of tl.notes) if (!n.isRest && n.instrument) needed.add(n.instrument);
      await Promise.all(
        [...needed].map(async (inst) => {
          bank[inst] = await loadSamples(ctx, inst);
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    } finally {
      setLoading(false);
    }

    if (!tl.notes.some((n) => !n.isRest)) {
      setError("No playable notes in this score.");
      return;
    }
    // The view may have unmounted while we were fetching — its cleanup has already run
    // (handleRef still null), so starting now would leak audio nothing can ever stop. Bail.
    // Past this point everything is synchronous, so the handle we set below is always visible
    // to a later unmount cleanup.
    if (!aliveRef.current || gen !== genRef.current) return;
    handleRef.current?.stop(); // seek while already playing = clean restart
    const fixed = tl;
    setPlaying(true);
    handleRef.current = playMelody(fixed, {
      ctx,
      a4: effectiveA4,
      samples: bank,
      bpm,
      tempoMap,
      startBeat: from.beat,
      startSec: from.sec,
      onIndex: (i) => {
        onIndexRef.current?.(i);
      },
      // The cursor rides the CLOCK, not the note list: a note can span more than one written
      // position (a tie is two noteheads sounding as one merged note), and the note it came
      // from can only name the first. See MelodyOptions.onBeat.
      onBeat: onBeatRef.current ? (b) => onBeatRef.current?.(b) : undefined,
      onTime: onTimeRef.current ? (sec) => onTimeRef.current?.(sec) : undefined,
      onEnd: () => {
        handleRef.current = null;
        setPlaying(false);
      },
    });
  };

  useImperativeHandle(ref, () => ({
    playFrom: (beat: number) => void play({ beat: Math.max(0, beat) }),
    playFromSeconds: (sec: number) => void play({ sec: Math.max(0, sec) }),
    stop,
  }));

  return (
    <>
      <button
        className="tonal"
        disabled={disabled || loading || (!timeline && !target)}
        onClick={playing ? stop : () => void play({ beat: 0 })}
        title="Hear the melody (no mic, no scoring)"
      >
        {playing ? "Stop" : loading ? "Loading…" : label}
      </button>
      {error && <span className="status-bad">{error}</span>}
      {playing && onSilent && (
        <span className="hint" style={{ fontSize: "0.75rem" }}>
          🔇 on silent — the melody is muted; flip the ring/silent switch off to hear it
        </span>
      )}
    </>
  );
});
