/**
 * Turning a recommendation's `ref` into something the user can actually DO.
 *
 * The student model has always emitted a `ref` on every recommendation and plan
 * segment (baseline.py mints them) — and the client has never once read it. The
 * result: we tell someone "practise the octave hand-frame drill", show them a
 * reason, and give them a single button meaning "I did it". There is no way to
 * start the thing we just recommended.
 *
 * A ref is one of three shapes:
 *
 *   ex_<name>       a catalog exercise   (9 of them, EXERCISE_CATALOG in baseline.py)
 *   builtin:<id>    a built-in score     (GET /scores/<id>/musicxml)
 *   tool:<name>     a tool               (only tool:tuner is minted today)
 *
 * The app has no exercise *engine* — there is no screen that knows what
 * `ex_shift_ladder` is. Building one is a feature, not a wiring job. So this maps
 * each exercise to the closest activity that already exists and can actually be
 * practised in. That's honest: the drill is a scale-shape drill, and Scales is
 * where you play scale shapes. When there's a real exercise player, this table is
 * the thing that gets deleted.
 */

/** Screens App.tsx can push. Kept structural rather than importing Push, so this
 *  module stays free of App's import graph (it's used by Home and the profile). */
export type LaunchTarget = "tuner" | "metronome" | "scales" | "bowcheck" | "play";

/**
 * Catalog exercise -> the existing activity that best fits it.
 *
 * Must stay in step with EXERCISE_CATALOG in apps/server/app/student/baseline.py.
 * Deliberately NOT exhaustive-checked: an id the server adds before the client
 * knows about it simply isn't launchable yet (no Start button) rather than
 * crashing or launching something wrong. Version skew must degrade, not break.
 */
export const EXERCISE_ACTIVITY: Record<string, LaunchTarget> = {
  // Pitch/left-hand shapes — you play them as scales.
  ex_scale_long_tones: "scales",
  ex_octave_frame: "scales",
  ex_shift_ladder: "scales",
  ex_string_crossing_arps: "scales",
  ex_articulation_patterns: "scales",
  // Pulse work — the metronome IS the exercise.
  ex_rhythm_subdivision: "metronome",
  // Bow-arm work — Bow Check watches the bow.
  ex_open_string_lanes: "bowcheck",
  ex_dynamic_swells: "bowcheck",
  // Sustained-pitch control — the tuner gives the cent-accurate feedback it needs.
  ex_vibrato_pulses: "tuner",
};

export type ParsedRef =
  | { kind: "exercise"; target: LaunchTarget }
  | { kind: "builtin"; scoreId: string }
  | { kind: "tool"; target: LaunchTarget }
  | null;

/** Resolve a ref to what it should open, or null when nothing can open it.
 *  null is a normal answer — the caller hides the Start button rather than
 *  offering one that does nothing. */
export function parseRef(ref: string | undefined | null): ParsedRef {
  const r = (ref ?? "").trim();
  if (!r) return null;

  if (r.startsWith("tool:")) {
    const name = r.slice(5);
    // Only tools that are real screens. tool:tuner is the only one minted today.
    if (name === "tuner" || name === "metronome") return { kind: "tool", target: name };
    return null;
  }

  if (r.startsWith("builtin:")) {
    const id = r.slice(8).trim();
    return id ? { kind: "builtin", scoreId: id } : null;
  }

  // hasOwn, not a bare index: EXERCISE_ACTIVITY is a plain object, so a ref of
  // "toString" or "constructor" resolved up the prototype chain to a FUNCTION,
  // passed the truthy check, and was handed on as a launch target.
  if (!Object.hasOwn(EXERCISE_ACTIVITY, r)) return null;
  const target = EXERCISE_ACTIVITY[r];
  return target ? { kind: "exercise", target } : null;
}

/** Is there anything to start? Drives whether the UI offers the button at all. */
export function canLaunchRef(ref: string | undefined | null): boolean {
  return parseRef(ref) !== null;
}
