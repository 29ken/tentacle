/**
 * Self-detection guard for the Drone mode: with the volume up, the phone's mic
 * picks up the drone from its own speaker — clearly from ~C#5 upward, where the
 * speaker reproduces the fundamental strongly and the OS echo canceller (tuned
 * for speech) stops helping. The leak's tell is inhuman steadiness: a synthesized
 * tone tracks within a fraction of a cent, while even a good bowed sustain
 * wobbles a few cents. That tell only exists in RAW detector output — feed this
 * per-hop frames (usePitch onFrame), never the smoothed `reading`, whose
 * median + One-Euro stage flattens a player's wobble to machine-steadiness and
 * makes anyone practicing near the drone pitch false-flag as leak. Pure and
 * unit-tested; the Drone view suppresses flagged readings instead of
 * "measuring" them.
 *
 * Steadiness alone is not enough, though, and it fails exactly where drone
 * practice lives — at the unison. Two ways a real player reads machine-steady:
 * the drone's own partials dominate the mic mix and drag the estimate onto the
 * drone pitch, and an open string (the classic drone exercise) genuinely holds
 * inside a couple of cents. Pitch cannot separate those from leak, because at
 * the unison the player and the drone ARE the same pitch. Loudness can: the leak
 * is only ever our own oscillator attenuated by the speaker→mic path, while an
 * instrument at playing distance runs 15–30 dB above it. So steadiness proposes
 * and energy disposes — `DroneFloor` learns the drone-alone mic level and
 * `droneOnly` refuses to call anything above it leak, however in-tune it is.
 */

export const LEAK_WINDOW = 12; // raw hops (~a quarter second) needed before judging
export const LEAK_NEAR_CENTS = 35; // must sit this close to the drone fundamental
export const LEAK_SPREAD_CENTS = 2; // max peak-to-peak — under this, no human bow
export const LEAK_RMS_FACTOR = 2; // +6 dB over the drone's own echo = someone is playing
export const LEAK_CALIB_FRAMES = 24; // ~0.5 s: the floor is learned from the hops right
// after the drone starts, while the player is still lifting the instrument.

/** One raw hop, as the leak guard needs it: what pitch, and how loud. */
export interface LeakFrame {
  hz: number;
  rms: number;
}

const FLOOR_ATTACK = 0.25; // ease down quickly toward any new quiet level
const FLOOR_RELEASE = 1.0002; // ...and creep up only ~1 %/s (see DroneFloor)

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  // Average the two middle samples on an even-length input instead of taking the
  // upper one, which biased both callers high in the same direction every time:
  // the drone-leak RMS test, and the calibrated noise floor it is measured
  // against. Odd-length inputs are unaffected.
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** True when the recent readings look like the drone hearing itself. */
export function droneLeak(recentHz: number[], droneHz: number): boolean {
  if (!(droneHz > 0) || recentHz.length < LEAK_WINDOW) return false;
  const cents = recentHz.map((hz) => 1200 * Math.log2(hz / droneHz));
  if (!cents.every((c) => Math.abs(c) <= LEAK_NEAR_CENTS)) return false;
  return Math.max(...cents) - Math.min(...cents) <= LEAK_SPREAD_CENTS;
}

/**
 * True when the mic is hearing more than the drone alone. Median, not mean, so a
 * single chair creak can't fake a bow. A floor of 0 means "not learned yet" —
 * unknowable rather than quiet, so we decline to judge.
 */
export function playingOverDrone(recentRms: number[], floorRms: number): boolean {
  if (!(floorRms > 0) || recentRms.length === 0) return false;
  return median(recentRms) > floorRms * LEAK_RMS_FACTOR;
}

/**
 * The Drone view's actual question: is this the drone hearing itself, and only
 * itself? Steady at the drone pitch AND no louder than the drone alone.
 */
export function droneOnly(recent: LeakFrame[], droneHz: number, floorRms: number): boolean {
  if (recent.length < LEAK_WINDOW) return false;
  const rms = recent.map((f) => f.rms);
  const hz = recent.map((f) => f.hz);
  return !playingOverDrone(rms, floorRms) && droneLeak(hz, droneHz);
}

/**
 * Learns the mic level of the drone ALONE — our own oscillator as it comes back
 * through the speaker→mic path — which is what separates leak from a player at
 * the unison.
 *
 * Seeded from the first ~0.5 s after the drone starts (the player is still
 * raising the instrument), then asymmetrically tracked: fast down, very slow up.
 * The asymmetry is the whole trick. Down-fast means any pause in the playing
 * re-finds the true floor immediately, so a calibration taken while the player
 * was already bowing — or a drop in device volume — self-corrects at the next
 * gap. Up-slow (~1 %/s, ~a minute to double) means a long loud passage can't
 * poison the floor into thinking the instrument is the drone, while a volume
 * bump mid-drone still recovers on its own.
 *
 * Reset it whenever the drone stops or retunes: a new pitch is a new speaker
 * response (a phone barely reproduces a low drone at all), so the old floor
 * doesn't carry over.
 */
export class DroneFloor {
  private level = 0;
  private calib: number[] = [];

  /** Feed every raw hop's RMS while the drone is sounding. */
  push(rms: number): void {
    if (this.calib.length < LEAK_CALIB_FRAMES) {
      this.calib.push(rms);
      // Median of what we have: one stray attack during calibration can't skew it.
      this.level = median(this.calib);
      return;
    }
    if (rms < this.level) this.level += (rms - this.level) * FLOOR_ATTACK;
    else this.level *= FLOOR_RELEASE;
  }

  /** The drone-alone mic level, or 0 while it is still being learned. */
  get(): number {
    return this.calib.length >= LEAK_CALIB_FRAMES ? this.level : 0;
  }

  reset(): void {
    this.level = 0;
    this.calib = [];
  }
}
