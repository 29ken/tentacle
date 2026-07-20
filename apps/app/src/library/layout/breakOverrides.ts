/**
 * The user's page-turn edits: what they mean, whether they are legal, and where they are kept.
 *
 * WHY A MODULE AND NOT STATE IN THE EDITOR: `pageBreaks.resolveBreaks` takes overrides as a
 * pair of raw number lists, which is the right shape for a resolver and a terrible shape for a
 * UI to construct by hand. "Remove measure 20" is `added.filter(...)` when WE added it and
 * `removed.push(...)` when the publisher did; get that backwards and the override set grows a
 * contradiction (a measure in both lists) that `resolveBreaks` only tolerates because it has a
 * documented tie-break. Every one of those decisions is arithmetic over sets, i.e. exactly the
 * kind of thing this project has no way to test inside a React component — so it lives here and
 * `BreakEditor.tsx` is left holding an input box.
 *
 * THE CANONICAL FORM IS THE POINT. Every function here returns overrides that are sorted,
 * deduped, integer-only, and DISJOINT — a measure is never both added and removed. That makes
 * the stored document readable by a human debugging a support question, makes two equal edits
 * compare equal, and means the tie-break in `resolveBreaks` exists only as a guard against a
 * corrupt file rather than as something this editor routinely leans on.
 *
 * PROVENANCE IS A FIRST-CLASS OUTPUT, not a label the UI guesses at. `resolveBreaks` folds
 * three sources into one flat list of numbers and deliberately forgets which was which; the
 * editor's entire honesty claim ("we are following the engraver here, and guessing there")
 * depends on remembering. `resolveWithSources` re-runs the same precedence and keeps the origin
 * attached, so the two can never disagree about the SET while disagreeing about the STORY.
 *
 * WHAT THIS MODULE KNOWS THAT THE RENDERER CANNOT DO — see `PUBLISHER_BREAKS_ARE_ENGRAVED`.
 */
import type { BreakOverrides } from "./pageBreaks.ts";

/** Where one page break came from. */
export type BreakSource = "publisher" | "computed" | "yours";

export const EMPTY_OVERRIDES: BreakOverrides = { added: [], removed: [] };

/**
 * Can a break the ENGRAVER printed be taken away?
 *
 * No, and this constant exists so that the reason is written down next to the button that is
 * disabled because of it. `ScoreView` applies breaks by INJECTING `<print new-page="yes"/>` into
 * the MusicXML and letting OSMD honour it (`pageBreaks.injectBreaks`). Injection only ever adds:
 * a `new-page` the publisher already wrote is part of the file, so a "removed" publisher break
 * would still be obeyed by the renderer no matter what this override set says. Offering the
 * button anyway would be the worst outcome — the user taps it, the list updates, and the page
 * still turns in the same place.
 *
 * Removing our OWN and our COMPUTED breaks works, because neither is in the file until we put
 * it there. Lifting this restriction means teaching `injectBreaks` to strip attributes as well
 * as add them, which is a change to that module, not to this one.
 */
export const PUBLISHER_BREAKS_ARE_ENGRAVED = true;

/** Everything a legality question needs: the two candidate sources and the score's real range. */
export interface BreakContext {
  /** Trusted publisher breaks — `pageBreaks.publisherBreaks`, so `[]` when not trusted. */
  publisher: readonly number[];
  /** Our heuristic's breaks. */
  computed: readonly number[];
  /** The score's first and last PRINTED measure numbers. */
  first: number;
  last: number;
}

export interface ResolvedBreak {
  measure: number;
  source: BreakSource;
}

const ints = (xs: readonly number[]): number[] =>
  [...new Set(xs.filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);

/** Canonical form: sorted, deduped, integers, and `added` wins any measure in both lists. */
export function normalize(o: BreakOverrides): BreakOverrides {
  const added = ints(o.added);
  const inAdded = new Set(added);
  return { added, removed: ints(o.removed).filter((m) => !inAdded.has(m)) };
}

/** Which source `resolveBreaks` will actually use as its base. Publisher wins wholesale. */
export function baseSource(ctx: BreakContext): "publisher" | "computed" {
  return ctx.publisher.length > 0 ? "publisher" : "computed";
}

/**
 * The breaks that will actually happen, each carrying where it came from.
 *
 * Mirrors `resolveBreaks` exactly — same base choice, same removal, same additions, same
 * "a break on the first measure is a no-op" drop — and the module's tests pin the two against
 * each other so a change to one cannot silently outrun the other.
 */
export function resolveWithSources(ctx: BreakContext, o: BreakOverrides): ResolvedBreak[] {
  const norm = normalize(o);
  const base = baseSource(ctx) === "publisher" ? ctx.publisher : ctx.computed;
  const baseKind: BreakSource = baseSource(ctx) === "publisher" ? "publisher" : "computed";
  const removed = new Set(norm.removed);
  const out = new Map<number, BreakSource>();
  for (const m of base) if (!removed.has(m)) out.set(m, baseKind);
  // A user addition that merely restates a base break keeps the base's provenance: the honest
  // answer to "where did this break come from?" is the engraver, even if the user typed it too.
  for (const m of norm.added) if (!out.has(m)) out.set(m, "yours");
  out.delete(ctx.first);
  return [...out.entries()]
    .map(([measure, source]) => ({ measure, source }))
    .sort((a, b) => a.measure - b.measure);
}

/** Why this break cannot be removed, or null when it can. */
export function removalBlockedReason(source: BreakSource): string | null {
  if (source === "publisher" && PUBLISHER_BREAKS_ARE_ENGRAVED) {
    return "The publisher engraved this page turn into the file, so it can't be taken out yet.";
  }
  return null;
}

export type EditResult =
  | { ok: true; overrides: BreakOverrides }
  | { ok: false; error: string };

/**
 * Add a page break at a printed measure number.
 *
 * Every rejection carries a sentence a player can act on rather than a code — this is a text
 * box on an iPad next to a music stand, and "invalid input" is not a thing anyone can fix.
 */
export function addBreak(o: BreakOverrides, ctx: BreakContext, measure: number): EditResult {
  if (!Number.isInteger(measure)) return { ok: false, error: "Type a measure number." };
  if (measure < ctx.first || measure > ctx.last) {
    return {
      ok: false,
      error: `This score runs from measure ${ctx.first} to ${ctx.last}.`,
    };
  }
  if (measure === ctx.first) {
    return { ok: false, error: `Measure ${measure} already starts the first page.` };
  }
  const current = resolveWithSources(ctx, o);
  if (current.some((b) => b.measure === measure)) {
    return { ok: false, error: `A page already starts at measure ${measure}.` };
  }
  const norm = normalize(o);
  // Re-instating a base break the user had removed is an un-removal, not an addition: it keeps
  // the override set minimal and keeps the break's provenance pointing at whoever chose it.
  const wasRemoved = norm.removed.includes(measure);
  return {
    ok: true,
    overrides: normalize(
      wasRemoved
        ? { added: norm.added, removed: norm.removed.filter((m) => m !== measure) }
        : { added: [...norm.added, measure], removed: norm.removed },
    ),
  };
}

/** Remove the page break at a printed measure number, if it is ours to remove. */
export function removeBreak(o: BreakOverrides, ctx: BreakContext, measure: number): EditResult {
  if (!Number.isInteger(measure)) return { ok: false, error: "Type a measure number." };
  const hit = resolveWithSources(ctx, o).find((b) => b.measure === measure);
  if (!hit) return { ok: false, error: `No page starts at measure ${measure}.` };
  const blocked = removalBlockedReason(hit.source);
  if (blocked) return { ok: false, error: blocked };
  const norm = normalize(o);
  // Dropping our own addition beats recording a removal on top of it: the shortest override set
  // that produces the wanted result is the one that stays comprehensible after twenty edits.
  if (norm.added.includes(measure)) {
    return {
      ok: true,
      overrides: normalize({ added: norm.added.filter((m) => m !== measure), removed: norm.removed }),
    };
  }
  return { ok: true, overrides: normalize({ added: norm.added, removed: [...norm.removed, measure] }) };
}

/**
 * The overrides that turn one break set into another — how "use the computed layout instead"
 * is expressed without `resolveBreaks` needing a way to be told which base to use.
 *
 * The resolver's base is not a user-settable knob (a trusted publisher layout wins wholesale,
 * by design), so switching layouts is done in the only vocabulary the resolver accepts: the
 * exact difference between the two sets.
 */
export function overridesForTarget(
  base: readonly number[],
  target: readonly number[],
): BreakOverrides {
  const inBase = new Set(base);
  const inTarget = new Set(target);
  return normalize({
    added: [...inTarget].filter((m) => !inBase.has(m)),
    removed: [...inBase].filter((m) => !inTarget.has(m)),
  });
}

// --- storage -----------------------------------------------------------------

/**
 * Where a score's overrides live.
 *
 * Keyed by whatever the caller calls the piece — for `ScoreView` that is the MusicXML URL,
 * which is stable per piece across sessions and devices. localStorage rather than the
 * Filesystem tier `markDoc` uses: this is two short arrays, and being SYNCHRONOUS means an
 * edit survives the app being backgrounded a frame later without any flush machinery.
 */
export const breakKey = (scoreId: string): string => `tentacle.breaks.${scoreId}`;

/** Permissive on purpose: a corrupt entry means "no overrides", never a reader that won't open. */
export function parseOverrides(raw: string | null | undefined): BreakOverrides {
  if (!raw) return EMPTY_OVERRIDES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_OVERRIDES;
    const o = parsed as { added?: unknown; removed?: unknown };
    const nums = (v: unknown): number[] =>
      Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
    return normalize({ added: nums(o.added), removed: nums(o.removed) });
  } catch {
    return EMPTY_OVERRIDES;
  }
}

export const serializeOverrides = (o: BreakOverrides): string => JSON.stringify(normalize(o));

/** True when this override set says nothing — the signal that storage can be dropped entirely. */
export const isEmptyOverrides = (o: BreakOverrides): boolean =>
  o.added.length === 0 && o.removed.length === 0;

export function loadOverrides(scoreId: string): BreakOverrides {
  if (typeof localStorage === "undefined") return EMPTY_OVERRIDES;
  try {
    return parseOverrides(localStorage.getItem(breakKey(scoreId)));
  } catch {
    return EMPTY_OVERRIDES;
  }
}

export function saveOverrides(scoreId: string, o: BreakOverrides): void {
  if (typeof localStorage === "undefined") return;
  try {
    // An empty set is stored as ABSENCE rather than as `{"added":[],"removed":[]}`, so a user
    // who resets a piece leaves no trace behind and the key stops existing.
    if (isEmptyOverrides(normalize(o))) localStorage.removeItem(breakKey(scoreId));
    else localStorage.setItem(breakKey(scoreId), serializeOverrides(o));
  } catch {
    /* quota or private mode — the edit still applies to this session */
  }
}
