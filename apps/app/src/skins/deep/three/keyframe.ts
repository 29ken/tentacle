/**
 * Sparse, hand-authored keyframes — the actual structure professional camera
 * curves are built from (Unity's Keyframe, Unreal Sequencer's per-key Bezier
 * tangents, Kochanek-Bartels' per-key tension/continuity/bias), NOT a sum of
 * continuous procedural functions.
 *
 * WHY THIS FILE EXISTS. A spring-damper or a sine wave is the right tool for
 * a LIVE, reactive system responding to input nobody can predict. It is the
 * wrong tool for a fixed, six-second, fully-known sequence — which is exactly
 * the case where an animator sits down with a graph editor and places a
 * handful of keys, because every beat is already decided. A spring driving a
 * Vector3 moves x, y and z with the same time-constant, which is TWINNING —
 * animators' own word for the amateur tell of two things moving identically.
 * A sum of sine waves at "incommensurate" frequencies still has a nonzero
 * derivative on every channel at every instant, which is the second tell:
 * real cinematography is mostly STILLNESS, one clear move at a time; a camera
 * that never stops moving on some axis denies the eye a reference frame and
 * reads as nervous rather than confident.
 *
 * Each key carries its own IN and OUT tangent — Hermite interpolation, so a
 * key can decelerate sharply arriving and depart slowly, independently. A
 * `hold` key freezes the value across the segment that follows it — a literal
 * zero-derivative span, the thing a spring can only approach asymptotically
 * and never actually reach.
 */

export interface Key {
  t: number;
  v: number;
  /** Slope arriving at this key. Omit to infer a smooth pass-through. */
  in?: number;
  /** Slope departing this key. Omit to infer a smooth pass-through. */
  out?: number;
  /** Freeze at `v` for the whole segment that follows — a true hold. */
  hold?: boolean;
}

const hermite = (p0: number, m0: number, p1: number, m1: number, s: number): number => {
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
};

/** A track: one channel's own sparse keys, on its own clock — deliberately
 *  not synchronised with any other track's key times. */
export class Track {
  private keys: Key[];

  constructor(keys: Key[]) {
    this.keys = [...keys].sort((a, b) => a.t - b.t);
  }

  at(t: number): number {
    const keys = this.keys;
    if (t <= keys[0].t) return keys[0].v;
    if (t >= keys[keys.length - 1].t) return keys[keys.length - 1].v;
    let i = 0;
    while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
    const a = keys[i];
    const b = keys[i + 1];
    if (a.hold) return a.v;
    const span = b.t - a.t;
    const s = span > 0 ? (t - a.t) / span : 0;
    const m0 = (a.out ?? (b.v - a.v)) * span;
    const m1 = (b.in ?? (b.v - a.v)) * span;
    return hermite(a.v, m0, b.v, m1, s);
  }
}

/** A Vector3-valued track — three independent Tracks under one name, still
 *  on their own per-axis key times if you give them different ones; usually
 *  built from one array of {t, x, y, z} for convenience. */
export class Vec3Track {
  private x: Track;
  private y: Track;
  private z: Track;

  constructor(keys: { t: number; x: number; y: number; z: number; hold?: boolean }[]) {
    this.x = new Track(keys.map((k) => ({ t: k.t, v: k.x, hold: k.hold })));
    this.y = new Track(keys.map((k) => ({ t: k.t, v: k.y, hold: k.hold })));
    this.z = new Track(keys.map((k) => ({ t: k.t, v: k.z, hold: k.hold })));
  }

  at(t: number, out: { x: number; y: number; z: number }): void {
    out.x = this.x.at(t);
    out.y = this.y.at(t);
    out.z = this.z.at(t);
  }
}
