/**
 * What a piece SOUNDS like when you listen to it — every instrument part, merged.
 *
 * The server's default part is the one it *grades*: deliberately a single part, so a
 * player isn't scored against the accompaniment they aren't playing. Listening wants the
 * opposite — the whole piece. On a piano grand staff music21 imports each staff as its
 * own part, so that graded default is the right hand alone, which is why the bass never
 * sounded. Here we fetch every part and merge them into one timeline.
 *
 * Kept out of ListenButton.tsx so it carries no React/Web-Audio baggage (and stays
 * directly testable).
 */
import { api, type AnalyzeTarget, type ScorePart, type ScoreTimeline } from "../api/client.ts";
import { instrumentFor } from "./sampler.ts";
import { mergeTimelines, playTimelineFromResponse, type PlayTimeline } from "./timeline.ts";

export interface ListenTimeline {
  /** All the chosen parts merged into one timeline, in beat order. */
  timeline: PlayTimeline;
  /** Every part the score has (not just the chosen ones) — for a part picker. */
  parts: ScorePart[];
}

/**
 * Fetch a piece and merge its parts into one sounding timeline.
 *
 * `only` picks a subset of part indexes (isolate an instrument / one hand); omit it —
 * or pass an empty array — to hear the whole score. Indexes that don't exist are ignored,
 * and a selection that matches nothing falls back to all parts, so this never returns a
 * silent timeline.
 *
 * Per-part timelines are cached by the api layer, so re-merging a different selection of
 * an already-heard piece costs no network.
 */
export async function fetchListenTimeline(
  target: AnalyzeTarget,
  title: string,
  only?: number[],
): Promise<ListenTimeline> {
  // `true` = spell trills/mordents/turns out into the notes they sound. Safe here and ONLY
  // here: this is the listen path. The grading path fetches without it, so a player is never
  // marked down for not playing every note of an ornament.
  const first = await api.getTimeline(target, undefined, true);
  const defaultIndex = first.part_index ?? 0;
  // Older servers report neither `parts` nor `part_index` — treat that as a lone part.
  const all: ScorePart[] = first.parts?.length
    ? first.parts
    : [{ index: defaultIndex, name: title || "Part 1" }];
  const picked = only?.length ? all.filter((p) => only.includes(p.index)) : all;
  // ponytail: every part at once, one request each. Fine for the corpus we actually have —
  // solo and piano scores, a handful of parts — but a full orchestral score would fire a
  // request per stave and then sound them all at once. If that ever turns up, cap the
  // default selection here (the picker can still opt into the rest).
  const wanted = picked.length ? picked : all;
  const fetched: ScoreTimeline[] = await Promise.all(
    // Reuse the part we already hold rather than re-requesting it.
    wanted.map((p) => (p.index === defaultIndex ? first : api.getTimeline(target, p.index, true))),
  );

  // Tag each part's notes with the instrument to sound them with, BEFORE merging — once the
  // parts are interleaved into one beat-ordered stream there's no way back to which part a
  // note came from, and a violin sonata would come out as all piano (or all violin).
  const perPart = fetched.map((d, i) => {
    const inst = instrumentFor(wanted[i]?.name);
    const tl = playTimelineFromResponse(title, d);
    return { ...tl, notes: tl.notes.map((n) => ({ ...n, instrument: inst })) };
  });

  return { timeline: mergeTimelines(perPart, title), parts: all };
}
