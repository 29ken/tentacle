/**
 * What a multi-page scan is *made of*, in between "the camera returned a photo" and
 * "Save produced bytes" — held as a value, not as a handful of React useStates.
 *
 * WHY this exists as its own module: the scanner accumulates the only copy of work the
 * user cannot cheaply redo. Nothing is persisted until Save, so every page lives in
 * memory for the whole session, and a single unguarded state transition throws away
 * five photographs. That is the highest-consequence logic in the feature and it was
 * previously spread across three `useState` calls and an `addPage` that could only ever
 * append — which is exactly why a mis-cropped page 2 of 6 had no fix short of
 * discarding all six. A React component cannot be unit-tested in node here (there is no
 * jsdom in this project), so the rule pipeline.ts follows applies: the part that loses
 * data is the part that gets tested, and the component keeps only pointer drags and
 * canvas.
 *
 * THE ONE IDEA worth holding: a session is a list of committed pages plus at most one
 * DRAFT — the photo currently under the corner handles. `draftIndex` says where that
 * draft belongs when it settles: `null` means "append as a new page", a number means
 * "this is committed page N pulled back out for re-cropping". Re-crop and add-page are
 * therefore the same operation with a different index, rather than two code paths where
 * only one of them was ever written. Page ORDER is preserved through a re-crop for the
 * obvious reason that page order is the document.
 *
 * Every function here is total and returns a new session; none of them can drop a page
 * except the two named for it (`removePage`, `discardDraft`). An out-of-range index is
 * a no-op rather than a throw — index staleness is a UI race (a tap landing on a strip
 * that just re-rendered), and losing the session to an exception is a far worse answer
 * to it than doing nothing.
 */
import type { Pt } from "./geom.ts";

/** One taken photo: the data URL we re-decode at save time, plus its SOURCE dimensions. */
export interface CapturedShot {
  dataUrl: string;
  width: number;
  height: number;
}

/** A quad in NORM space (0..1 fractions of the photo), in canonical TL, TR, BR, BL order. */
export type NormQuad = readonly [Pt, Pt, Pt, Pt];

/** A photo plus the corners the user settled on for it. */
export interface ScanPageDraft {
  shot: CapturedShot;
  quad: NormQuad;
  /**
   * The spread split decided in the finishing stage, carried to Save so the saved
   * PDF has the page count the preview showed: a fraction of the flattened width
   * where the fold was found and accepted, `null` for "keep as one page" (no fold,
   * or the split vetoed), and `undefined` for a page never shown the stage at all
   * — Save then detects, as it always did. Preview and Save used to decide
   * independently, at different scales, and could disagree (audit b1#20).
   */
  gutterFrac?: number | null;
}

export interface ScanSession {
  /** Pages the user has finished with, in document order. */
  readonly committed: readonly ScanPageDraft[];
  /** The photo currently under the corner handles, if any. */
  readonly draft: ScanPageDraft | null;
  /** Where `draft` lands when committed: null appends, a number replaces that page. */
  readonly draftIndex: number | null;
}

export function emptySession(): ScanSession {
  return { committed: [], draft: null, draftIndex: null };
}

/** Total pages the session would save right now — what the heading and Save button count. */
export function pageCount(s: ScanSession): number {
  return s.committed.length + (s.draft !== null && s.draftIndex === null ? 1 : 0);
}

/** Every page in document order, with the draft folded into its place. This is the
 *  single definition of "what Save saves"; nothing else should assemble that list. */
export function collectPages(s: ScanSession): ScanPageDraft[] {
  if (s.draft === null) return [...s.committed];
  if (s.draftIndex === null) return [...s.committed, s.draft];
  const out = [...s.committed];
  out[s.draftIndex] = s.draft;
  return out;
}

/** Update the draft in place — the corner drag. Ignored when there is no draft, so a
 *  stray pointer event after a discard cannot resurrect a page. */
export function setDraftQuad(s: ScanSession, quad: NormQuad): ScanSession {
  if (s.draft === null) return s;
  return { ...s, draft: { ...s.draft, quad } };
}

/** Fold the draft back into the page list, leaving nothing under the handles. */
export function commitDraft(s: ScanSession): ScanSession {
  if (s.draft === null) return s;
  return { committed: collectPages(s), draft: null, draftIndex: null };
}

/**
 * A new photo arrived. `replaceDraft` distinguishes the two ways that happens, and
 * getting it wrong is how you either lose a page or silently duplicate one:
 *   - "Retake" REPLACES what is under the handles (the bad shot is meant to die).
 *   - "Add page" commits it first, so the finished page survives.
 */
export function beginPage(s: ScanSession, page: ScanPageDraft, replaceDraft = false): ScanSession {
  if (replaceDraft && s.draft !== null) return { ...s, draft: page };
  const base = commitDraft(s);
  return { ...base, draft: page, draftIndex: null };
}

/** Pull a committed page back under the corner handles, keeping its position in the
 *  document. The current draft is committed first rather than dropped. */
export function editPage(s: ScanSession, index: number): ScanSession {
  const base = commitDraft(s);
  if (index < 0 || index >= base.committed.length) return base;
  return { committed: base.committed, draft: base.committed[index], draftIndex: index };
}

/** Remove one committed page. If the draft was that page it goes too; if the draft sat
 *  after it, its index shifts down so it does not land on a different page. */
export function removePage(s: ScanSession, index: number): ScanSession {
  if (index < 0 || index >= s.committed.length) return s;
  const committed = s.committed.filter((_, i) => i !== index);
  if (s.draftIndex === null) return { ...s, committed };
  if (s.draftIndex === index) return { committed, draft: null, draftIndex: null };
  return {
    committed,
    draft: s.draft,
    draftIndex: s.draftIndex > index ? s.draftIndex - 1 : s.draftIndex,
  };
}

/**
 * Throw away just the photo under the handles — the affordance whose absence made
 * Cancel the only way to reject a bad shot, and therefore the reason a bad 5th photo
 * cost the user the first four. Re-cropping an existing page and discarding it removes
 * that page; a fresh unconmitted shot just disappears.
 */
/** Stamp the draft with the split it was shown (see ScanPageDraft.gutterFrac). */
export function decideDraft(s: ScanSession, gutterFrac: number | null | undefined): ScanSession {
  if (!s.draft || gutterFrac === undefined) return s;
  return { ...s, draft: { ...s.draft, gutterFrac } };
}

export function discardDraft(s: ScanSession): ScanSession {
  if (s.draft === null) return s;
  if (s.draftIndex === null) return { ...s, draft: null };
  return removePage({ ...s, draft: null, draftIndex: null }, s.draftIndex);
}

/**
 * Whether backing out would destroy captured work. Cancel is unconditional destruction
 * of an unsaved, unrecoverable session, so the caller uses this to require a second
 * tap — not for politeness, but because Cancel is also the button a user reaches for
 * when they only mean to reject the current photo.
 */
export function hasUnsavedWork(s: ScanSession): boolean {
  return pageCount(s) > 0 || s.draft !== null;
}
