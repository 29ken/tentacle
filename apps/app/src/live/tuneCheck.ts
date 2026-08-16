/**
 * "Is your instrument actually in tune?" — asked once in a while, right before a
 * graded run, and never twice in a row.
 *
 * A beginner playing on a violin whose A sits 30 cents flat gets red on every
 * note and concludes they can't play. Worse, the deep report reads a uniform lean
 * as a HABIT and tells them to change their hand frame — advice aimed at their
 * technique when the fix is a peg. This is the guard: hear one open string before
 * the count-in and say which way to turn what.
 *
 * The whole design problem is not being annoying. A check in front of every take
 * would be worse than the bug it prevents, so:
 *
 *   * it is TIME-gated, not per-take — a violin does not drift in ten minutes, so
 *     one pass covers the next half hour of playing;
 *   * skipping is always available and quiets it for the same half hour, so
 *     "no thanks" is respected rather than re-asked on the very next run;
 *   * a player whose instrument IS in tune is through it in about a second: play
 *     any open string, see the tick, go.
 *
 * The verdict logic is pure and lives here so it can be tested without a mic.
 */
import { nearestString, stringLabel } from "../tuner/guide.ts";
import type { StringInstrument } from "../state/useInstrument.ts";

/** How long a passed check is trusted. Half an hour of playing is well inside
 *  what a settled instrument holds, and it keeps the prompt rare. */
export const FRESH_MS = 30 * 60_000;
/** How long a skip quiets the prompt. Deliberately the same: declining is an
 *  answer, and re-asking on the next take is exactly the nagging to avoid. */
export const SNOOZE_MS = 30 * 60_000;

/** Consecutive agreeing frames before a reading is believed. The detector is
 *  steady on an open string, so this is ~150 ms — long enough to ignore the
 *  attack transient, short enough to feel instant. */
export const STABLE_FRAMES = 6;
/** Frames may wander this much and still count as agreeing (cents). */
export const STABLE_SPREAD_CENTS = 12;

export interface TuneCheckMemory {
  /** When a check last passed (epoch ms), or null if never. */
  lastPassedAt: number | null;
  /** When the player last skipped one. */
  lastSkippedAt: number | null;
}

/**
 * Whether to ask before this run. Anything unknown resolves to "don't ask": the
 * check is a helpful nudge, and a nudge that fires on a state we can't reason
 * about is just noise.
 */
export function isDue(memory: TuneCheckMemory, now: number): boolean {
  const { lastPassedAt, lastSkippedAt } = memory;
  if (lastSkippedAt != null && now - lastSkippedAt < SNOOZE_MS) return false;
  if (lastPassedAt != null && now - lastPassedAt < FRESH_MS) return false;
  return true;
}

export interface OpenStringReading {
  /** The open string this frame was nearest to, e.g. "A4". */
  name: string;
  /** Signed distance from that string, negative = flat. */
  cents: number;
}

/**
 * Collapse the last few frames into a reading worth acting on, or null while the
 * player is still finding the string. Requires STABLE_FRAMES in a row on the SAME
 * string within STABLE_SPREAD_CENTS — otherwise a bow change or a neighbouring
 * note would flip the instruction mid-sentence.
 */
export function stableReading(frames: readonly OpenStringReading[]): OpenStringReading | null {
  if (frames.length < STABLE_FRAMES) return null;
  const recent = frames.slice(-STABLE_FRAMES);
  const name = recent[0].name;
  if (!recent.every((f) => f.name === name)) return null;
  const cents = recent.map((f) => f.cents);
  if (Math.max(...cents) - Math.min(...cents) > STABLE_SPREAD_CENTS) return null;
  // The median, so one wild frame inside an otherwise steady window can't drag it.
  const sorted = [...cents].sort((a, b) => a - b);
  return { name, cents: sorted[Math.floor(sorted.length / 2)] };
}

/**
 * A heard pitch as an open-string reading, or null when it isn't near one — the
 * player noodling a stopped note must not be graded as a slack string.
 * `midi` is fractional (the detector's continuous pitch), so the cents offset
 * falls straight out of the distance to the nearest open string.
 */
export function toOpenString(
  midi: number | null,
  instrument: StringInstrument,
): OpenStringReading | null {
  const target = nearestString(midi, instrument);
  if (target == null || midi == null) return null;
  return { name: target.name, cents: (midi - target.midi) * 100 };
}

/** "A", "D" — what the player calls the string they're holding. */
export const openStringLabel = stringLabel;
