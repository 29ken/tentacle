import { useRef } from "react";

/**
 * Tap-tempo button: tap a steady beat a few times and it sets the BPM from the
 * average interval. A long pause (>2s) starts a fresh count, and only the last
 * few taps are averaged so it tracks if you settle into a new tempo. Pairs with
 * the tempo slider — drag for fine control, tap to "feel in" a tempo. The button
 * label always reads "Tap"; the resulting BPM shows on the tempo slider, not here.
 */
export function TapTempo({
  onTap,
  min = 40,
  max = 208,
  disabled,
}: {
  onTap: (bpm: number) => void;
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  const taps = useRef<number[]>([]);

  const tap = () => {
    const now = performance.now();
    const t = taps.current;
    if (t.length && now - t[t.length - 1] > 2000) t.length = 0; // long gap → restart
    t.push(now);
    if (t.length > 5) t.shift();
    if (t.length >= 2) {
      let sum = 0;
      for (let i = 1; i < t.length; i++) sum += t[i] - t[i - 1];
      const bpm = Math.min(max, Math.max(min, Math.round(60000 / (sum / (t.length - 1)))));
      onTap(bpm);
    }
  };

  return (
    <button
      type="button"
      className="zoom-btn tap-tempo-btn"
      onClick={tap}
      disabled={disabled}
      aria-label="Tap tempo"
      title="Tap a steady beat to set the tempo"
    >
      Tap
    </button>
  );
}
