import { useCallback, useState } from "react";
import { effectiveTempoMap, type PlayTimeline } from "../live/timeline.ts";
import { TapTempo } from "./TapTempo.tsx";
import { useTf } from "../i18n.ts";

export const MIN_BPM = 40;
export const MAX_BPM = 208;

const clamp = (bpm: number) => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));

interface TempoSliderProps {
  bpm: number;
  onChange: (bpm: number) => void;
  /** The score's own marking — shows a snap-back button once the slider moves off it. */
  scoreBpm?: number | null;
  /** Slider caption; defaults to "Tempo". A piece with tempo changes labels each
   *  section, e.g. "Tempo 2 · from bar 9". */
  label?: string;
  disabled?: boolean;
}

/** Playback-tempo slider with −/+ nudge buttons and reset to the score's marking. */
export function TempoSlider({ bpm, onChange, scoreBpm, label = "Tempo", disabled }: TempoSliderProps) {
  const tf = useTf();
  return (
    <div className="tempo-control">
      <label className="a-ref" style={{ flex: 1 }}>
        {label} · {bpm} bpm
        <input
          type="range"
          min={MIN_BPM}
          max={MAX_BPM}
          value={bpm}
          onChange={(e) => onChange(Number(e.target.value))}
          disabled={disabled}
        />
      </label>
      <div className="tempo-step">
        <TapTempo onTap={onChange} min={MIN_BPM} max={MAX_BPM} disabled={disabled} />
        <button
          className="zoom-btn"
          onClick={() => onChange(clamp(bpm - 1))}
          disabled={disabled}
          aria-label="Slower"
        >
          −
        </button>
        <button
          className="zoom-btn"
          onClick={() => onChange(clamp(bpm + 1))}
          disabled={disabled}
          aria-label="Faster"
        >
          +
        </button>
        {scoreBpm != null && bpm !== scoreBpm && (
          <button
            className="zoom-btn"
            onClick={() => onChange(scoreBpm)}
            disabled={disabled}
            title={tf("Reset to the score's {bpm} bpm", { bpm: scoreBpm })}
          >
            ⟳
          </button>
        )}
      </div>
    </div>
  );
}

/** One adjustable tempo section of a piece (a piece with no tempo changes has one). */
export interface TempoSection {
  /** Notation beat this tempo takes effect at (0 for the opening tempo). */
  beat: number;
  /** Current, user-adjustable bpm. */
  bpm: number;
  /** The score's own marking here — for the per-slider snap-back button. */
  scoreBpm: number;
}

/** Human label for a section: "Tempo 1 · from the start", "Tempo 2 · from bar 9". */
export function sectionLabel(
  index: number,
  beat: number,
  beatsPerMeasure?: number,
  pickupBeats = 0,
): string {
  const n = `Tempo ${index + 1}`;
  if (beat <= 0) return `${n} · from the start`;
  if (beatsPerMeasure && beatsPerMeasure > 0) {
    const bar = Math.floor((beat - pickupBeats) / beatsPerMeasure) + 1;
    return `${n} · from bar ${Math.max(1, bar)}`;
  }
  return `${n} · from beat ${Math.round(beat)}`;
}

/**
 * Tempo state for a Listen preview. Starts unset (sliders hidden), seeds from the
 * catalog's single tempo when known, then ADOPTS the fetched timeline — which may
 * carry mid-piece tempo changes, yielding one adjustable section per change. Each
 * section remembers the score's own marking so its slider can snap back to it.
 */
export function useTempo() {
  const [sections, setSections] = useState<TempoSection[] | null>(null);
  // Meter of the adopted timeline, for labeling sections by bar.
  const [meter, setMeter] = useState<{ beatsPerMeasure: number; pickupBeats: number }>({
    beatsPerMeasure: 4,
    pickupBeats: 0,
  });

  /** Re-seed from the catalog's single tempo (piece changed). null = unknown. */
  const reset = useCallback((initial?: number | null) => {
    const r = initial != null && initial > 0 ? Math.round(initial) : null;
    setSections(r == null ? null : [{ beat: 0, bpm: r, scoreBpm: r }]);
  }, []);

  /** Learn the real tempo map from a fetched timeline. Keeps the player's current
   *  slider values when the section structure is unchanged; otherwise adopts the
   *  score's tempos (e.g. on first fetch, or a catalog-seeded single → real multi). */
  const adopt = useCallback((tl: PlayTimeline) => {
    setMeter({ beatsPerMeasure: tl.beatsPerMeasure, pickupBeats: tl.pickupBeats });
    setSections((prev) => {
      const next: TempoSection[] = effectiveTempoMap(tl).map(([beat, bpm]) => ({
        beat,
        bpm: Math.round(bpm),
        scoreBpm: Math.round(bpm),
      }));
      // Same shape as before → preserve any sliders the user already dragged.
      if (prev && prev.length === next.length) {
        return next.map((s, i) => ({ ...s, bpm: prev[i].bpm }));
      }
      return next;
    });
  }, []);

  /** Set one section's bpm (the i-th slider). */
  const setSectionBpm = useCallback((i: number, bpm: number) => {
    setSections((prev) => (prev ? prev.map((s, j) => (j === i ? { ...s, bpm } : s)) : prev));
  }, []);

  /** The override map to hand the player, or null until a tempo is known. */
  const tempoMap: [number, number][] | null = sections
    ? sections.map((s) => [s.beat, s.bpm])
    : null;

  return { sections, meter, setSectionBpm, reset, adopt, tempoMap };
}
