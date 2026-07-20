/**
 * Multi-part "play with accompaniment": which part the player plays, which parts
 * the app sounds under them, and how many voices that accompaniment may spend.
 *
 * The live scorer grades ONE part (the player's chosen line). A multi-part piece
 * (violin + piano, a piano grand staff, …) has other parts the player isn't
 * playing; sounding those UNDER the player turns a bare metronome run into playing
 * with a backing track. This module holds the pure decisions — no React, no Web
 * Audio — so they're directly testable; `accompaniment.ts` schedules the audio and
 * `PlayAlong.tsx`/`LiveSettings.tsx` wire the UI.
 *
 * Mic-bleed: the accompaniment is sounded through the speakers only behind the same
 * headphone gate as the melody guide (see headphones.ts / LiveSettings). This module
 * never touches audio; it just decides WHAT would play.
 */
import type { ScorePart, ScoreTimeline } from "../api/client.ts";
import { instrumentFor } from "./sampler.ts";
import { mergeTimelines, playTimelineFromResponse, soundingHzsFor, type PlayTimeline } from "./timeline.ts";

/**
 * PRODUCT KNOB — default the accompaniment toggle OFF.
 *
 * Matches today's `melody:false`, and the accompaniment is headphone-gated, so
 * defaulting it ON would surprise a player on the speaker (the toggle would sit
 * disabled) and, once headphones are on, start every run with a backing track they
 * didn't ask for. Ken can flip this to `true` to make "play with accompaniment" the
 * default posture for multi-part pieces.
 */
export const ACCOMPANIMENT_DEFAULT_ON = false;

/**
 * PRODUCT / PERFORMANCE KNOB — the accompaniment's mix level, relative to the
 * player and to the existing melody guide.
 *
 * The melody guide (the player's OWN line) sits at 0.11 per voice; the accompaniment
 * is the OTHER parts and should sit a touch under that so it supports rather than
 * competes with the player. Per sounding pitch, scaled down for chords by the caller.
 */
export const ACCOMPANIMENT_LEVEL = 0.09;

/**
 * PRODUCT / PERFORMANCE KNOB — cap on SIMULTANEOUS accompaniment voices.
 *
 * A dense multi-part accompaniment (a thick piano reduction, or many parts at once)
 * could spawn dozens of concurrent oscillators, which janks/overruns WebAudio on an
 * iPad. We cap the number of pitches sounding at any instant to this budget (see
 * `budgetVoices`); the densest overlapping notes past the cap are dropped so the
 * texture thins rather than the graph glitching. 8 comfortably covers violin + piano
 * and a small ensemble while staying well under WebAudio's practical ceiling.
 */
export const MAX_ACCOMPANIMENT_VOICES = 8;

/**
 * The part the player plays by default: the server's `part_index` (its
 * `solo_part_index` — the string soloist, or the first part with notes), clamped
 * into range. 0 when the server reported nothing usable.
 */
export function defaultPlayPart(parts: ScorePart[], partIndex: number | undefined): number {
  if (partIndex != null && parts.some((p) => p.index === partIndex)) return partIndex;
  return parts[0]?.index ?? 0;
}

/**
 * The part indexes that make up the ACCOMPANIMENT: every part except the one the
 * player plays. Empty when the piece has fewer than two parts (nothing to sound
 * under the player) — the single-part case where no accompaniment UI is shown.
 */
export function accompanimentPartIndexes(parts: ScorePart[], playIndex: number): number[] {
  if (parts.length < 2) return [];
  return parts.map((p) => p.index).filter((i) => i !== playIndex);
}

/** A note's occupancy for the voice budget: the beats it sounds over, and how many
 *  pitches it sounds at once (1 for a single note, N for an N-note chord). */
export interface VoiceSpan {
  start: number;
  end: number;
  voices: number;
}

/**
 * Cap SIMULTANEOUS voices to `maxVoices`, returning a keep/drop flag per input span
 * (aligned to the input order). Greedy over start time: a note is kept when there's
 * room for its voices on top of what's still sounding, otherwise dropped — so a
 * thick accompaniment thins to fit the budget instead of overrunning the audio
 * graph. A note is always kept when nothing else is sounding (`active === 0`), so a
 * lone big chord still plays and the accompaniment never falls totally silent.
 *
 * Pure so the budgeting is unit-testable; the audio scheduler maps the kept spans to
 * oscillators (see accompaniment.ts).
 */
export function budgetVoices(spans: VoiceSpan[], maxVoices: number): boolean[] {
  // Process in start order (stable), but report keeps in the caller's original order.
  const order = spans.map((_, i) => i).sort((a, b) => spans[a].start - spans[b].start);
  const keep = new Array<boolean>(spans.length).fill(false);
  // Voices still sounding, as (end, voices) — pruned as the clock passes each end.
  let active: { end: number; voices: number }[] = [];
  let activeVoices = 0;
  for (const i of order) {
    const s = spans[i];
    active = active.filter((a) => {
      if (a.end <= s.start + 1e-9) {
        activeVoices -= a.voices;
        return false;
      }
      return true;
    });
    if (activeVoices === 0 || activeVoices + s.voices <= maxVoices) {
      keep[i] = true;
      active.push({ end: s.end, voices: s.voices });
      activeVoices += s.voices;
    }
  }
  return keep;
}

/** Fetch ONE part's note timeline (the same part-aware `/notes` fetch the Listen
 *  preview uses); the caller supplies it so this module stays free of the api layer
 *  and directly testable, and so library / built-in / uploaded pieces each route
 *  through their own endpoint. */
export type PartFetcher = (part?: number) => Promise<ScoreTimeline>;

/**
 * Fetch and merge the accompaniment — every part except the one the player plays —
 * into one timeline the engine can sound under the player. Each part is tagged with
 * the instrument to voice it with BEFORE merging (the parts interleave into one
 * beat-ordered stream afterward, losing which part a note came from), mirroring the
 * Listen preview's `fetchListenTimeline`.
 *
 * Returns null when the piece has no accompaniment parts (single-part, or the player
 * plays the only notated part) — the caller then sounds just the metronome/guide.
 */
export async function fetchAccompaniment(
  fetch: PartFetcher,
  parts: ScorePart[],
  playIndex: number,
  title: string,
): Promise<PlayTimeline | null> {
  const indexes = accompanimentPartIndexes(parts, playIndex);
  if (indexes.length === 0) return null;
  const fetched = await Promise.all(indexes.map((i) => fetch(i)));
  const perPart = fetched.map((data, k) => {
    const part = parts.find((p) => p.index === indexes[k]);
    const inst = instrumentFor(part?.name);
    const tl = playTimelineFromResponse(title, data);
    return { ...tl, notes: tl.notes.map((n) => ({ ...n, instrument: inst })) };
  });
  const merged = mergeTimelines(perPart, title);
  // Nothing sounding (all rests) is the same as no accompaniment to the caller.
  return merged.notes.some((n) => !n.isRest) ? merged : null;
}

/** The voice spans of an accompaniment timeline, for `budgetVoices` — one per
 *  sounding (non-rest) note, its beats and how many pitches it sounds at the given
 *  A4. Kept here (not in the audio module) so the mapping is testable. */
export function voiceSpansFor(tl: PlayTimeline, a4: number): { note: number; span: VoiceSpan }[] {
  const out: { note: number; span: VoiceSpan }[] = [];
  tl.notes.forEach((n, i) => {
    if (n.isRest) return;
    const voices = soundingHzsFor(n, a4).length;
    if (voices === 0) return;
    out.push({ note: i, span: { start: n.beatStart, end: n.beatStart + n.durationBeats, voices } });
  });
  return out;
}
