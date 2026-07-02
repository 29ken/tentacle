/**
 * Just-intonation interval reading against a drone. The Tune needle judges a
 * note against equal temperament in isolation; against a sustained reference
 * the musical target is the PURE (beat-free) interval instead — a pure fifth
 * sits ~+2¢ above the ET fifth, a just major third ~14¢ under the ET third.
 * Pure and unit-tested; the Drone view just renders it.
 */

export interface IntervalReading {
  /** Short label, e.g. "P5". A whole-octave match reads "P1" with octaves > 0. */
  short: string;
  /** Full name, e.g. "perfect fifth". */
  name: string;
  /** Whole octaves folded out of the distance (0 = within one octave). */
  octaves: number;
  /** True when the played note is below the drone. */
  below: boolean;
  /** Signed offset from the pure interval: + wide, − narrow. */
  cents: number;
}

/** 5-limit just intervals (plus the classic 45/32 tritone and 9/5 seventh). */
const INTERVALS = [
  { short: "P1", name: "unison", cents: 0 },
  { short: "m2", name: "minor second", cents: 111.73 }, // 16/15
  { short: "M2", name: "major second", cents: 203.91 }, // 9/8
  { short: "m3", name: "minor third", cents: 315.64 }, // 6/5
  { short: "M3", name: "major third", cents: 386.31 }, // 5/4
  { short: "P4", name: "perfect fourth", cents: 498.04 }, // 4/3
  { short: "TT", name: "tritone", cents: 590.22 }, // 45/32
  { short: "P5", name: "perfect fifth", cents: 701.96 }, // 3/2
  { short: "m6", name: "minor sixth", cents: 813.69 }, // 8/5
  { short: "M6", name: "major sixth", cents: 884.36 }, // 5/3
  { short: "m7", name: "minor seventh", cents: 1017.6 }, // 9/5
  { short: "M7", name: "major seventh", cents: 1088.27 }, // 15/8
  { short: "P8", name: "octave", cents: 1200 },
] as const;

/** The nearest pure interval between the drone and the played pitch, and how far
 *  off pure the player sits. Null when either frequency is unusable. */
export function pureInterval(droneHz: number, playedHz: number): IntervalReading | null {
  if (!(droneHz > 0) || !(playedHz > 0)) return null;
  const total = 1200 * Math.log2(playedHz / droneHz);
  const below = total < 0;
  const abs = Math.abs(total);
  const octaves = Math.floor(abs / 1200);
  const r = abs - octaves * 1200;
  let best: (typeof INTERVALS)[number] = INTERVALS[0];
  let off = r - best.cents;
  for (const iv of INTERVALS) {
    const d = r - iv.cents;
    if (Math.abs(d) < Math.abs(off)) {
      best = iv;
      off = d;
    }
  }
  // "P8 + n oct" and "P1 + (n+1) oct" are the same pitch — normalize to P1.
  if (best.short === "P8") {
    return { short: "P1", name: "unison", octaves: octaves + 1, below, cents: off };
  }
  return { short: best.short, name: best.name, octaves, below, cents: off };
}

/** Compact label for the reading, e.g. "P5 above" or "M3 +1 oct below". */
export function intervalLabel(iv: IntervalReading): string {
  const oct = iv.octaves > 0 ? ` +${iv.octaves} oct` : "";
  if (iv.short === "P1" && iv.octaves > 0) {
    return `${iv.octaves} octave${iv.octaves > 1 ? "s" : ""} ${iv.below ? "below" : "above"}`;
  }
  if (iv.short === "P1") return "unison";
  return `${iv.short}${oct} ${iv.below ? "below" : "above"}`;
}
