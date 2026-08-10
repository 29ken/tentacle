/**
 * When the account's copy of a score's marks is read and written.
 *
 * Split from `markDoc.ts` so the store stays "which score is open, wired to storage" and
 * the network policy — debounce, conflict retry, what to do when the open score changed
 * mid-flight — lives in one readable place with the reasoning attached.
 *
 * THE PUSH HAS ITS OWN, LONGER DEBOUNCE, and that is the main thing this module exists to
 * get right. The local save coalesces at 400ms because a lost stroke costs the user their
 * work; the upload does not need to be anywhere near that eager, and at 400ms a single
 * scribbled fingering would be a dozen round trips. So local stays fast and the network
 * coalesces at `PUSH_DEBOUNCE_MS`, with a guaranteed push on every exit path (leaving the
 * reader, backgrounding the app) so nothing waits on a timer that may never fire.
 *
 * PULLING IS MERGED INTO THE LIVE DOCUMENT, never assigned over it. The fetch resolves
 * some hundreds of ms after the score opens, by which time the player may already be
 * mid-stroke; replacing the document then would throw that stroke away. Merging into
 * whatever is current at the moment the response lands is both safe and, because the
 * merge is a union, correct.
 */

import { MarksConflict, fetchMarks, pushMarks } from "../../api/marks.ts";
import { createSaver, parseDoc, serializeDoc, type Saver } from "./markDoc.ts";
import { mergeDocs } from "./markMerge.ts";
import type { MarkDoc } from "./types.ts";

export interface MarkSync {
  /** Fetch the account's copy of `scoreId` and merge it into the open document. */
  pull(scoreId: string): Promise<void>;
  /** Note that `doc` should reach the account; resets the debounce window. */
  queue(doc: MarkDoc): void;
  /** Upload anything pending now. Safe to call when idle. */
  flush(): Promise<void>;
}

export interface MarkSyncDeps {
  /** Merge a document arriving from the account into the live one. Must be the store's
   *  `apply`, so the result is committed, undoable, and saved locally like any edit. */
  merge(fn: (doc: MarkDoc) => MarkDoc): void;
  /** The document the store currently holds — read fresh after a merge, never captured. */
  current(): MarkDoc;
  /** The score the store currently has open, for discarding responses that arrived late. */
  openScoreId(): string | null;
  /**
   * How long uploads are coalesced, in ms.
   *
   * REQUIRED, and passed in from `markDoc.ts` rather than defaulted from a constant here,
   * because these two modules import each other. A module-level `const` read while the
   * cycle is still resolving is a TDZ crash at import time — whereas the functions they
   * exchange are hoisted and safe. Keeping every value this module needs in its arguments
   * means nothing of its module scope has to exist yet when the store is constructed.
   */
  delayMs: number;
}

/**
 * Wire the account lane for one store.
 *
 * Everything is best-effort by construction: `api/marks.ts` turns signed-out, offline and
 * unsupported into "no remote half", and the only error this has to reason about is the
 * conflict, which has a remedy.
 */
export function createMarkSync(deps: MarkSyncDeps): MarkSync {
  const { merge, current, openScoreId } = deps;

  /**
   * Upload one document, resolving a conflict by merging rather than by choosing.
   *
   * A 409 means another device wrote since we last read. Its document comes back in the
   * error, so we merge it into what is open — the player SEES the other device's marks
   * appear, which is the point of the feature — and push the union once. The retry is
   * capped at one deliberately: a second conflict means a third device is writing right
   * now, and the local document is safe on disk either way, so the next open reconciles
   * it. Looping here would be an unbounded retry storm on the drawing path.
   */
  const upload = async (doc: MarkDoc): Promise<void> => {
    try {
      await pushMarks(doc.scoreId, serializeDoc(doc), doc.rev);
    } catch (e) {
      if (!(e instanceof MarksConflict)) return; // soft failure — the next push retries
      if (e.doc === null) return;
      const remote = parseDoc(doc.scoreId, e.doc);
      // Only fold it in if that score is still open; otherwise the store holds a
      // different document and merging into it would put marks on the wrong piece.
      if (openScoreId() !== doc.scoreId) return;
      merge((d) => mergeDocs(d, remote));
      const merged = current();
      if (merged.scoreId !== doc.scoreId) return;
      try {
        await pushMarks(merged.scoreId, serializeDoc(merged), merged.rev);
      } catch {
        /* still contended — the document is on disk; the next open reconciles it */
      }
    }
  };

  const pusher: Saver = createSaver(upload, deps.delayMs);

  return {
    pull: async (scoreId) => {
      const remote = await fetchMarks(scoreId);
      if (!remote) return;
      // The reader may have moved on while this was in flight.
      if (openScoreId() !== scoreId) return;
      const doc = parseDoc(scoreId, remote.doc);
      if (!doc.marks.length && !doc.deleted?.length) return; // nothing to fold in
      const before = current();
      merge((d) => mergeDocs(d, doc));
      const after = current();
      // The merge is a no-op when the account had nothing this device lacks. When it
      // DID change things, the union may also contain marks the account has never seen
      // (drawn here while offline), so push it back rather than waiting for an edit.
      if (after !== before) pusher.queue(after);
    },
    queue: (doc) => pusher.queue(doc),
    flush: () => pusher.flush(),
  };
}
