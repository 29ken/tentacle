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
 * PULLING HAPPENS ON OPEN AND ON EVERY FOREGROUND, and the second of those is what makes this
 * sync visible at all. `markDoc`'s `open` returns early for the score already open, so a reader
 * left sitting on one piece — an iPad on a stand — would otherwise never hear from the account
 * again after the first fetch: marks drawn on the phone would appear only once that score was
 * closed and re-opened. Coming back to the app is exactly the moment the other device's work is
 * waiting, and it costs one request. See `useAnnot.refresh`.
 *
 * A PUSH THAT NEVER LANDED IS REMEMBERED (markPending.ts). Everything here fails soft, which
 * is right for a local-first feature — but sign-out then erases the device's copy on the
 * grounds that the account has a backup, and for a document the account never took that was
 * simply untrue. So a queued document is listed as unsynced until the server acknowledges it,
 * and the purges skip whatever is still listed. The acknowledgement is read against the
 * REVISION that was queued, not merely against the score id — see `queuedRev`.
 *
 * PULLING IS MERGED INTO THE LIVE DOCUMENT, never assigned over it. The fetch resolves
 * some hundreds of ms after the score opens, by which time the player may already be
 * mid-stroke; replacing the document then would throw that stroke away. Merging into
 * whatever is current at the moment the response lands is both safe and, because the
 * merge is a union, correct.
 */

import { MarksConflict, MarksUpgradeRequired, fetchMarks, pushMarks } from "../../api/marks.ts";
import { createSaver, parseDoc, serializeDoc, type Saver } from "./markDoc.ts";
import { mergeDocs } from "./markMerge.ts";
import { clearPending, isPending, notePending } from "./markPending.ts";
import { marksUpgradeRequired, noteMarksUpgradeRequired } from "./markUpgrade.ts";
import type { MarkDoc } from "./types.ts";

export interface MarkSync {
  /** Fetch the account's copy of `scoreId` and merge it into the open document. Calls that
   *  land while one is already running for that same score share it rather than issuing a
   *  second request — see `running`. */
  pull(scoreId: string): Promise<void>;
  /** Note that `doc` should reach the account; resets the debounce window. */
  queue(doc: MarkDoc): void;
  /** Upload anything pending now. Safe to call when idle. */
  flush(): Promise<void>;
  /** Forget a queued upload without sending it — the change of account (`useAnnot.rescope`). */
  drop(): void;
  /** The account was renamed: what it last showed this device, and what is queued for it,
   *  are the same person's — re-key them, or the first push after the rename goes out with no
   *  guard at all (see `serverRev`). */
  rename(from: string, to: string): void;
}

export interface MarkSyncDeps {
  /** Merge a document arriving from the account into the live one. Must be the store's
   *  `absorb`, so the result is saved locally like any edit but is NOT an undo step: what
   *  the account contributed is not the player's to take back, and an undo that stepped
   *  over a merge pushed the pre-merge document up as the account's truth. */
  merge(fn: (doc: MarkDoc) => MarkDoc): void;
  /** The document the store currently holds — read fresh after a merge, never captured. */
  current(): MarkDoc;
  /** The score the store currently has open, for discarding responses that arrived late. */
  openScoreId(): string | null;
  /**
   * Whose account the lane is talking to right now.
   *
   * A response, or a queued upload, that outlives a change of owner is discarded: the fetch
   * went out under the previous account's token, and merging it into — or uploading it as —
   * the next account's document is the cross-account leak the scoping in markScope.ts exists
   * to prevent. Optional so a harness without accounts is unaffected.
   */
  owner?(): string | null;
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
/** A document waiting to go up, with the account it was edited under. */
interface Queued {
  doc: MarkDoc;
  owner: string | null;
}

export function createMarkSync(deps: MarkSyncDeps): MarkSync {
  const { merge, current, openScoreId } = deps;
  const owner = deps.owner ?? ((): string | null => null);

  /**
   * The NEWEST revision queued for upload, per account and score.
   *
   * The unsynced marker (markPending.ts) is a per-score boolean, so on its own it cannot tell
   * "the account has this document" from "the account has A document for this score" — and the
   * difference is a lesson's markings. An edit drawn while an earlier push is in flight queues a
   * strictly newer document, but `notePending` early-returns because the score is already listed;
   * when the in-flight push then succeeds it cleared the marker for the whole score, and the
   * NEWER document — everything drawn since — was left unprotected. If its own push then failed
   * (offline, a 413, a 503 from an unconfigured marks db) the sign-out purge deleted the only
   * copy of it, silently: an upload failure deliberately raises no `saveFailed`.
   *
   * So an acknowledgement clears the marker only when it names a revision at least as new as
   * the newest one queued. A stale entry can only ever keep a document listed as unsynced, which
   * costs a purge that leaves a file behind — the safe direction of this trade.
   */
  const queuedRev = new Map<string, number>();
  /**
   * NUL cannot appear in an account name or a score id, so it splits a key without ambiguity.
   * It is named once, as an escape: the rename below walks each key up to it, and a literal
   * control character there turns this file binary for grep and ripgrep, so every source
   * scan skips the module without a word.
   */
  const REV_KEY_SEP = "\u0000";
  const revKey = (mine: string | null, scoreId: string): string => `${mine ?? ""}${REV_KEY_SEP}${scoreId}`;

  /**
   * What the ACCOUNT last showed us for a score, per account and score, and the thing every
   * push is guarded on.
   *
   * `doc.rev` cannot be that guard: it counts this device's own mutations, and one sweep of
   * the eraser is dozens of them. So the device that has drawn the most since its last merge
   * always holds the biggest number, whether or not it has ever seen the other device's work
   * — and a push ordered by it overwrote a document it had never merged, with no conflict to
   * act on. The pull path merges, so two devices that both read before writing converge; the
   * debounced push fires straight from the queue and does not, which is exactly the case
   * where the marks were lost.
   *
   * `null` means "the account holds nothing for this score", which is a different claim from
   * "I have never asked" — the latter is a missing entry, and sends no guard at all. A pull
   * that failed for want of a network reads as `null` here; the worst that costs is one 409
   * and a merge, which is the safe direction.
   */
  const serverRev = new Map<string, number | null>();

  /** The account took `doc`. Anything newer still waiting to go up keeps the score listed. */
  const acknowledged = (mine: string | null, doc: MarkDoc): void => {
    const key = revKey(mine, doc.scoreId);
    const newest = queuedRev.get(key);
    if (newest !== undefined && newest > doc.rev) return;
    queuedRev.delete(key);
    clearPending(mine, doc.scoreId);
  };

  /**
   * The pull already running, if any, with the score it is for.
   *
   * COMING BACK TO THE APP IS NOT ONE EVENT. iOS can deliver `visibilitychange` more than once
   * as the WKWebView is restored, and the reader may re-open the same score in the same tick, so
   * a refresh on foreground arrives in bursts. Each would otherwise be its own request merging
   * the identical document. Handing every caller in a burst the SAME in-flight promise makes the
   * burst cost one round trip; the merge being a union is what makes that safe rather than merely
   * cheaper — a repeat could never have corrupted anything, it was just waste.
   *
   * Cleared only by the pull that set it, so a pull for a DIFFERENT score (the reader moved on
   * mid-flight) starts its own and the older one's completion cannot clear it. The owner is
   * part of the key for the same reason: the re-open that follows a change of account must
   * not be handed the previous account's in-flight fetch.
   */
  let running: { scoreId: string; owner: string | null; done: Promise<void> } | null = null;

  /**
   * What to guard a push on when this device has never heard from the account.
   *
   * A push for a score no pull had answered for used to go out with no guard at all, and
   * the server's fallback for that is the ordering by `doc.rev` that `serverRev` exists to
   * replace — so the hole was exactly the one the guard was built to close. It is not a
   * rare hole: the open's pull is not awaited, and a flush on backgrounding skips the
   * debounce, so "open, stamp, switch apps" on slow wifi pushed unguarded and overwrote
   * whatever the other device had put there. If the open's pull is still in the air, its
   * answer is the guard, so wait for it. Otherwise the honest claim is `null`: this device
   * has merged NOTHING from the account, so only an insert may apply, and if the account
   * does hold something the 409 brings it back with the document to merge — one extra round
   * trip in the safe direction, where the old path had none.
   */
  const guardFor = async (key: string, scoreId: string, mine: string | null): Promise<number | null> => {
    const known = serverRev.get(key);
    if (known !== undefined) return known;
    if (running && running.scoreId === scoreId && running.owner === mine) {
      await running.done.catch(() => {});
      const learned = serverRev.get(key);
      if (learned !== undefined) return learned;
    }
    return null;
  };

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
  const upload = async ({ doc, owner: mine }: Queued): Promise<void> => {
    if (owner() !== mine) return; // queued by an account that is no longer the one signed in
    // The server has refused this build once already; every push would get the same 426,
    // so none is sent. The document is still listed as unsynced — see markUpgrade.ts.
    if (marksUpgradeRequired()) return;
    const key = revKey(mine, doc.scoreId);
    try {
      const base = await guardFor(key, doc.scoreId, mine);
      if (owner() !== mine) return; // the account changed while the guard was being read
      // Only a revision here means the account HAS it. Offline, signed out, a 413 over
      // the server's size cap and a 503 from an unconfigured marks db all come back
      // false, and the document stays listed as unsynced so the sign-out purge leaves it
      // alone. The revision is the SERVER's, not `doc.rev`: the account moves its stored
      // revision past whatever a write replaced, so guarding the next push on this
      // device's own count could name a state another device's write already shares.
      const stored = await pushMarks(doc.scoreId, serializeDoc(doc), doc.rev, base);
      if (stored !== false) {
        serverRev.set(key, stored); // the account holds this revision now
        acknowledged(mine, doc);
      }
    } catch (e) {
      if (e instanceof MarksUpgradeRequired) {
        // Not a soft failure: this build is done pushing until it is updated. Say so
        // once, stop the lane, and leave the document listed as unsynced.
        noteMarksUpgradeRequired(e.detail);
        return;
      }
      if (!(e instanceof MarksConflict)) return; // soft failure — the next push retries
      serverRev.set(key, e.rev); // what beat us is what the account holds
      if (e.doc === null) return;
      const remote = parseDoc(doc.scoreId, e.doc);
      // Only fold it in if that score is still open, for the same account; otherwise the
      // store holds a different document and merging into it would put marks on the wrong
      // piece — or into the wrong person's.
      if (openScoreId() !== doc.scoreId || owner() !== mine) return;
      merge((d) => mergeDocs(d, remote));
      const merged = current();
      if (merged.scoreId !== doc.scoreId) return;
      try {
        const stored = await pushMarks(merged.scoreId, serializeDoc(merged), merged.rev, e.rev);
        if (stored !== false) {
          serverRev.set(key, stored);
          acknowledged(mine, merged);
        }
      } catch {
        /* still contended — the document is on disk; the next open reconciles it */
      }
    }
  };

  const pusher: Saver<Queued> = createSaver(upload, deps.delayMs);

  /** Queue an upload AND record that the account is behind, so a sign-out that beats the
   *  debounce (or a push that never lands) can't take the only copy with it. */
  const pushQueue = (item: Queued): void => {
    notePending(item.owner, item.doc.scoreId);
    const key = revKey(item.owner, item.doc.scoreId);
    const newest = queuedRev.get(key);
    if (newest === undefined || item.doc.rev > newest) queuedRev.set(key, item.doc.rev);
    pusher.queue(item);
  };

  /**
   * The account holds nothing for this score, so the device's copy is the ONLY copy.
   *
   * This used to be the early return — which meant the one case where the local document
   * is irreplaceable was the one case that never pushed it. It waited for an edit instead,
   * and if none came before sign-out (which erases the device's copy) the markings were
   * gone for good. Sending it now costs one request that was already going to happen.
   */
  const pushLocal = (scoreId: string, mine: string | null): void => {
    const local = current();
    if (local.scoreId !== scoreId) return;
    if (local.marks.length || local.deleted?.length) pushQueue({ doc: local, owner: mine });
  };

  const runPull = async (scoreId: string, mine: string | null): Promise<void> => {
    const remote = await fetchMarks(scoreId);
    // The reader may have moved on — or the account changed — while this was in flight.
    if (openScoreId() !== scoreId || owner() !== mine) return;
    // This is the only place the device learns what the account holds, so it is where the
    // guard every later push carries is set — see `serverRev`.
    serverRev.set(revKey(mine, scoreId), remote ? remote.rev : null);
    if (!remote) return pushLocal(scoreId, mine);
    const doc = parseDoc(scoreId, remote.doc);
    if (!doc.marks.length && !doc.deleted?.length) return pushLocal(scoreId, mine);
    const before = current();
    merge((d) => mergeDocs(d, doc));
    const after = current();
    // The merge is a no-op when the account had nothing this device lacks. When it
    // DID change things, the union may also contain marks the account has never seen
    // (drawn here while offline), so push it back rather than waiting for an edit.
    //
    // AND A NO-OP MERGE IS NOT PROOF THE ACCOUNT IS CURRENT. The account's copy being a
    // subset of this device's is exactly what strokes and erases made offline look like
    // once the app is back on a network — the merge brings nothing, and nothing was
    // pushed. The queue that would have re-sent them is in memory and gone with the
    // relaunch; the unsynced marker (markPending.ts) is the durable record, and it was
    // read only by the purges. A lesson's markings stayed on the iPad that drew them
    // until the player happened to edit that same piece there again.
    if (after !== before || isPending(mine, scoreId)) pushQueue({ doc: after, owner: mine });
  };

  return {
    pull: (scoreId) => {
      const mine = owner();
      if (running && running.scoreId === scoreId && running.owner === mine) return running.done;
      const done = runPull(scoreId, mine).finally(() => {
        if (running?.done === done) running = null;
      });
      running = { scoreId, owner: mine, done };
      return done;
    },
    queue: (doc) => pushQueue({ doc, owner: owner() }),
    flush: () => pusher.flush(),
    drop: () => pusher.drop(),
    rename: (from, to) => {
      if (from === to) return;
      const rekey = <V,>(map: Map<string, V>): void => {
        for (const [key, value] of [...map]) {
          const split = key.indexOf(REV_KEY_SEP);
          if (key.slice(0, split) !== from) continue;
          map.delete(key);
          map.set(revKey(to, key.slice(split + 1)), value);
        }
      };
      rekey(serverRev);
      rekey(queuedRev);
    },
  };
}
