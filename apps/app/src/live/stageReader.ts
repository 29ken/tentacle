/**
 * WHICH READER the perform stage mounts — the same decision `FullscreenScore` makes when the
 * player opens this piece in the library, so a take is played on the layout it was read on.
 *
 * WHY THE STAGE HAS TO ASK AT ALL. The stage is the library reader (see `PerformStage`), but the
 * library has TWO of them: one frozen engraving for the whole piece, and the per-page reader that
 * re-engraves every user page at its own note size. `resolveReaderMode` owns which one a score
 * opens in — the piece's recorded choice, else legacy pixel ink, else per-page when the page turns
 * have been hand-edited. Mounting the other one puts the same bars in different places on the page
 * and, worse, mis-places page-frame (pixel) ink, which is a fraction of the PAGE BOX and therefore
 * exact only against the layout it was drawn on. So the stage runs the same rule rather than always
 * taking the single engraving.
 *
 * THE TWO THINGS THE STAGE ADDS to that rule, both about what it is handed:
 *
 *  - RAW MusicXML (a generated scale/drill) is always the single engraving. There is no document
 *    to have edited turns on, nowhere to have stored a choice, and the per-page reader takes a URL.
 *  - No URL at all — same answer, same reason.
 *
 * Pure and total, like `resolveReaderMode` itself, so the "a take is played on the reader's layout"
 * rule is pinned by a test instead of by opening a piece on an iPad.
 */
import { resolveReaderMode, type ReaderMode } from "../library/layout/readerMode.ts";

export interface StageReaderInput {
  /** The sheet's URL, when it has one (a library/built-in piece). */
  musicXmlUrl?: string;
  /** Raw MusicXML handed straight to the stage (a generated scale) — wins over the URL. */
  musicXml?: string;
  /** The piece's recorded reader choice (`loadReaderMode`), or null when never chosen here. */
  stored: ReaderMode | null;
  /** Has the player hand-edited this piece's page turns? (`loadOverrides` on the same URL.) */
  hasCustomTurns: boolean;
  /** Does the piece carry page-frame ink? Only consulted when nothing is stored. */
  hasPixelInk: boolean;
}

export function stageReaderMode(input: StageReaderInput): ReaderMode {
  if (input.musicXml || !input.musicXmlUrl) return "single";
  return resolveReaderMode({
    stored: input.stored,
    hasCustomTurns: input.hasCustomTurns,
    hasPixelInk: input.hasPixelInk,
  });
}
