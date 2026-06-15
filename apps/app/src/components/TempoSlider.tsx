import { useCallback, useState } from "react";
import { TapTempo } from "./TapTempo.tsx";

export const MIN_BPM = 40;
export const MAX_BPM = 208;

const clamp = (bpm: number) => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));

interface TempoSliderProps {
  bpm: number;
  onChange: (bpm: number) => void;
  /** The score's own marking — shows a snap-back button once the slider moves off it. */
  scoreBpm?: number | null;
  disabled?: boolean;
}

/** Playback-tempo slider with −/+ nudge buttons and reset to the score's marking. */
export function TempoSlider({ bpm, onChange, scoreBpm, disabled }: TempoSliderProps) {
  return (
    <div className="tempo-control">
      <label className="a-ref" style={{ flex: 1 }}>
        Tempo · {bpm} bpm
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
            title={`Reset to the score's ${scoreBpm} bpm`}
          >
            ⟳
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Tempo state for a Listen preview: starts unset (slider hidden), seeds from the
 * catalog's tempo when known and otherwise adopts the fetched timeline's, and
 * remembers the score's own marking so the slider can snap back to it.
 */
export function useTempo() {
  const [bpm, setBpm] = useState<number | null>(null);
  const [scoreBpm, setScoreBpm] = useState<number | null>(null);

  /** Re-seed both values (piece changed). Pass null/undefined when the tempo is unknown. */
  const reset = useCallback((initial?: number | null) => {
    const r = initial != null && initial > 0 ? Math.round(initial) : null;
    setBpm(r);
    setScoreBpm(r);
  }, []);

  /** Learn the score's real tempo from a fetched timeline; keeps any user override. */
  const adopt = useCallback((timelineBpm: number) => {
    const r = Math.round(timelineBpm);
    setScoreBpm(r);
    setBpm((b) => b ?? r);
  }, []);

  return { bpm, scoreBpm, setBpm, reset, adopt };
}
