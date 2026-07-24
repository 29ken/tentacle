/**
 * Which engraving SIZE a score was last read at — per score, per device.
 *
 * Why per score and not only a user default: the size a player picks is a property of the
 * PIECE in front of them (a dense orchestral part wants S, a beginner tune wants XL), and —
 * decisively — the first pixel-anchored mark LOCKS the score at its current size (pixel ink is
 * exact only against one frozen layout, see `frozenLayout.ENGRAVING_SIZES`). A locked score
 * must reopen at its locked size on every open, so the size has to be remembered against the
 * score, not just against the user. The user-default half of the resolution lives in
 * `useSheetPrefs.engravingSize`; `FullscreenScore` resolves per-score → user default.
 *
 * Same shape as `breakOverrides`' storage tail: keyed by the caller's score id (stable per
 * piece across sessions), localStorage because this is one short string and a SYNCHRONOUS
 * write survives the app being backgrounded a frame later. Everything above the storage guard
 * is pure, so the parse/fallback behavior is testable without a DOM.
 */
import { ENGRAVING_SIZES, type EngravingSizeKey } from "./frozenLayout.ts";

/** Where a score's size lives. */
export const scoreSizeKey = (scoreId: string): string => `tentacle.sheetSize.${scoreId}`;

/** A stored value only counts if it names a preset — junk degrades to "nothing stored". */
export function parseEngravingSize(raw: string | null | undefined): EngravingSizeKey | null {
  return ENGRAVING_SIZES.some((s) => s.key === raw) ? (raw as EngravingSizeKey) : null;
}

/** The size this score was last read at, or null when it has never been chosen here. */
export function loadScoreSize(scoreId: string): EngravingSizeKey | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return parseEngravingSize(localStorage.getItem(scoreSizeKey(scoreId)));
  } catch {
    return null;
  }
}

export function saveScoreSize(scoreId: string, key: EngravingSizeKey): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(scoreSizeKey(scoreId), key);
  } catch {
    /* quota or private mode — the size still applies to this session */
  }
}
