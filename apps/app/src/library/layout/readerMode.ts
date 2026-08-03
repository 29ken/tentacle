/**
 * WHICH READER a score opens in — one engraving for the whole piece, or every page engraved at its
 * own note size — per score, per device.
 *
 * WHY IT IS REMEMBERED AND NOT JUST DERIVED. The two layouts place a page's music differently: the
 * per-page reader scales each page up to fill itself, so a page the single engraving left half-blank
 * holds the same bars in a different place. Page-frame (pixel) ink is a fraction of the PAGE BOX, so
 * it is exact only against the layout it was drawn on — a piece that reopens in the other reader
 * would show its drawings shifted. Remembering the choice against the SCORE (the same reason
 * `scoreSize` is per score) is what keeps ink and layout together across sessions.
 *
 * THE DEFAULT, when nothing is stored, is Ken's rule: per-page sizing only differs from one
 * engraving when pages hold DIFFERENT numbers of measures, and that is exactly what hand-editing the
 * page turns creates (an 8-bar page and a 15-bar page at one size leaves the sparse one half blank).
 * A piece on OSMD's own pagination already fills every page at one size, so it opens on the
 * single-engraving reader, which is the device-proven one. The one exception is ink that PREDATES
 * this choice existing: it was necessarily drawn on the single engraving, so a piece carrying pixel
 * ink with no stored choice opens there regardless of its page turns, rather than shifting drawings
 * the user never agreed to move.
 *
 * THAT EXCEPTION ONLY STAYS TRUE BECAUSE THE WRITES BELOW HAPPEN — the rule cannot tell "ink drawn
 * before this existed" from "ink drawn in the per-page DEFAULT" by inspection, since the default is
 * reached without storing anything. So `FullscreenScore` records the mode at the two moments that
 * settle it: the first PIXEL mark (the stroke that pins the layout records which layout), and the
 * one-time resolution of a legacy-inked piece. Ink-free pieces are deliberately never stamped, so
 * they keep following the custom-turns default if their page turns change later. Change either
 * write and this exception starts re-placing drawings.
 *
 * Storage mirrors `scoreSize`: keyed by score id, localStorage (one short string, and a SYNCHRONOUS
 * write survives the app being backgrounded a frame later). Everything above the storage guard is
 * pure, so the resolution rule is pinned by tests rather than by opening pieces on an iPad.
 */

/** Which layout a score is read in. */
export type ReaderMode = "perPage" | "single";

/** Where a score's reader choice lives. */
export const readerModeKey = (scoreId: string): string => `tentacle.readerMode.${scoreId}`;

/** A stored value only counts if it names a mode — junk degrades to "nothing stored". */
export function parseReaderMode(raw: string | null | undefined): ReaderMode | null {
  return raw === "perPage" || raw === "single" ? raw : null;
}

/**
 * The reader a score should open in.
 *
 * `stored` wins whenever the user has made the choice for this piece. Otherwise: ink that predates
 * the choice pins the single engraving it was drawn on, and failing that, custom page turns are what
 * per-page sizing exists for.
 *
 * Pure and total — `hasPixelInk` is only consulted when nothing is stored, so a caller whose marks
 * have not loaded yet can resolve twice (once optimistically, once for real) and only ever change
 * its mind in the legacy-ink case.
 */
export function resolveReaderMode(input: {
  stored: ReaderMode | null;
  hasCustomTurns: boolean;
  hasPixelInk: boolean;
}): ReaderMode {
  if (input.stored) return input.stored;
  if (input.hasPixelInk) return "single";
  return input.hasCustomTurns ? "perPage" : "single";
}

/** The reader this score was last read in, or null when it has never been chosen here. */
export function loadReaderMode(scoreId: string): ReaderMode | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return parseReaderMode(localStorage.getItem(readerModeKey(scoreId)));
  } catch {
    return null;
  }
}

export function saveReaderMode(scoreId: string, mode: ReaderMode): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(readerModeKey(scoreId), mode);
  } catch {
    /* quota or private mode — the choice still applies to this session */
  }
}
