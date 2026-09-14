import { useEffect, useRef } from "react";
import { askAgeGate } from "../../api/community.ts";
import { ShelfConflict, fetchShelf, pushShelf } from "../../api/shelf.ts";
import { accountScope } from "../../state/accountScope.ts";
import { boundedFlush, type Flusher, type FlushResult } from "../../state/syncFlush.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { useDocTitles } from "../../state/useDocTitles.ts";
import { useDownloads } from "../../state/useDownloads.ts";
import { useImports } from "../../state/useImports.ts";
import { useLibraryFolders } from "../../state/useLibraryFolders.ts";
import { useGeneratedSheets } from "../generatedSheets.ts";
import { pieceKey } from "../libraryDocs.ts";
import { parseShelf, pruneShelf, serializeShelf, type ShelfDoc } from "./shelfDoc.ts";
import { applyShelf, localShelf } from "./shelfLocal.ts";
import { mergeShelf, shelfSignature } from "./shelfMerge.ts";
import { backfillDone, markBackfilled, notePiece, setShelfRev, shelfRev } from "./shelfPieces.ts";
import { sweepDue, sweepScans } from "./scanSync.ts";
import { libraryHold } from "../syncHold.ts";

/**
 * When the account's copy of the library shelf is read and written.
 *
 * Same lifecycle as the practice backup it sits beside (state/usePracticeSync): on sign-in
 * PULL, MERGE with whatever this device has, apply the union locally, and push it back —
 * so a fresh install gets the library, and a device that organised things offline before
 * signing in keeps that work. After that, any change to folders, filing, order, names or
 * generated sheets debounce-pushes a fresh document.
 *
 * PUSHES ARE GATED ON THE RESTORE. Until the pull for this token has landed, this device's
 * shelf is "what I happen to have", which on a fresh install is nothing. Uploading that
 * before hearing from the account would be a device with no library telling the account it
 * has no library. `restoredFor` is what makes that impossible.
 *
 * THE DEBOUNCE IS LONG BECAUSE DRAGGING IS CONTINUOUS. Reordering a shelf fires a store
 * write per drop, and a player tidying up makes a dozen in half a minute; each one would
 * otherwise be a round trip carrying the whole document. The local write is immediate
 * either way — the network is allowed to lag behind by a few seconds, and every exit path
 * flushes — INCLUDING SIGN-OUT, which is the one exit that used to cancel the push instead:
 * clearing the token tears the push effect down and its cleanup cleared the timer, and the
 * purge that followed deleted the only copy of whatever the debounce still held. signOut now
 * calls `flushShelfSync` first, and holds the shelf keys when that cannot land (see
 * state/accountScope LIBRARY_HOLD_KEY).
 */
const PUSH_DEBOUNCE_MS = 4000;
const RESTORE_RETRY_MS = 8000;

/**
 * Resolves when the first sync attempt for this session has settled — landed, given up, or
 * concluded there is nobody signed in.
 *
 * It exists for one caller: the sample fundamentals sheet is planted once ever, and the
 * flag saying it already happened lives in the account. Planting it before the account has
 * spoken would put back, on every new device, the sample the player threw away years ago.
 * Anything else in the library is free to render immediately from local state.
 */
let settle: () => void;
let settled = false;
const ready = new Promise<void>((resolve) => {
  settle = () => {
    settled = true;
    resolve();
  };
});

/** …and a cap on that wait. A restore that keeps failing retries forever by design, and
 *  anything gated on it would wait just as long — so the gate gives up well before a
 *  player would, and the worst case becomes a sample sheet planted twice rather than a
 *  Fundamentals folder that stays empty because the network is down. */
const SETTLE_CAP_MS = 15000;
if (typeof window !== "undefined") window.setTimeout(() => markSettled(), SETTLE_CAP_MS);

export const shelfSettled = (): Promise<void> => ready;

function markSettled(): void {
  if (!settled) settle();
}

/**
 * Sweep pieces that predate this feature into the account's manifest, once.
 *
 * Everything added from now on records itself as it arrives (see shelfPieces.notePiece),
 * but a library built before this shipped never had the chance — so on the first sync for
 * an account, the scans and offline pins already on this device are filed under the dates
 * they were actually added, not under today.
 *
 * The honest caveat used to be that on a device two people share, this handed whatever was
 * sitting in the local import list to whichever account synced first: the list has never
 * been account-scoped (it indexes files in the device's sandbox), so there is nothing here
 * to tell them apart. That question is now asked rather than assumed — the caller holds
 * this (and the byte sweep) until the anonymous claim is answered, and answering "no"
 * purges the list first. Every piece added after this is attributed to whoever was
 * actually signed in.
 */
function backfill(): void {
  if (backfillDone()) return;
  for (const scan of useImports.getState().list) {
    notePiece(
      {
        key: `scan:${scan.id}`,
        kind: "pdf",
        title: scan.title,
        composer: scan.composer,
        addedAt: scan.addedAt,
        scan,
      },
      scan.addedAt || Date.now(),
    );
  }
  for (const d of useDownloads.getState().list) {
    notePiece({
      key: pieceKey(d.source, d.ext_id),
      kind: "score",
      title: d.title,
      composer: d.composer,
      addedAt: 0,
      score: {
        uid: d.uid,
        source: d.source,
        ext_id: d.ext_id,
        title: d.title,
        composer: d.composer,
        instrument: d.instrument,
        musicxml_url: d.musicxml_url,
        kind: "musicxml",
      },
    });
  }
  markBackfilled();
}

/**
 * Upload one document, resolving a conflict by merging rather than by choosing.
 *
 * A 409 means another device wrote since we last read. Its document comes back in the
 * error, so we merge it into whatever this device now holds — the player SEES the other
 * device's folders appear, which is the point — and push the union once more. The retry is
 * capped at one deliberately: a second conflict means a third device is writing right now,
 * the merged shelf is already safe on disk, and the next change reconciles it. Looping
 * here would be an unbounded retry storm.
 *
 * RETURNS WHETHER THE SERVER ACTUALLY TOOK IT, and every caller has to care. `pushShelf`
 * fails SOFT — offline, signed out, a server with no library DB all resolve `false` rather
 * than throwing (only a 409 throws) — so advancing the stored rev on the way past treated
 * those as writes that landed. The rev is the server's conflict guard: it applies an upsert
 * only WHERE rev < excluded.rev, so a device that spent a flaky afternoon inflating its own
 * rev eventually pushes a number so far ahead that the guard can never fire again. Its next
 * successful push is then accepted with no 409 and no merge, and whatever the player's other
 * device did in the meantime — a rename, a folder deleted — is silently overwritten. The
 * rev may only move when the server says it took the document.
 */
export async function uploadShelf(doc: ShelfDoc): Promise<boolean> {
  const next = pruneShelf({ ...doc, rev: doc.rev + 1 }, Date.now());
  try {
    if (!(await pushShelf(serializeShelf(next), next.rev))) return false;
    setShelfRev(next.rev);
    taken();
    return true;
  } catch (e) {
    if (!(e instanceof ShelfConflict)) return false; // soft failure — the next push retries
    const winner = e.doc ? parseShelf(e.doc) : null;
    // Merge against what the stores hold NOW, not against `doc`: the player may have
    // dragged something else while this request was in flight, and re-applying a stale
    // snapshot over it would undo that in front of them.
    const merged = mergeShelf(localShelf(), winner ?? { ...next, rev: e.rev });
    // The server's rev is authoritative about how far the conversation has got, so the
    // union is filed at THAT rev — the one the account is known to hold, as the restore
    // does — and the retry goes out one past it. The stored rev used to be set to the
    // retry's own number here, before the retry was sent: a rev the server had not taken,
    // which is the drift the paragraph above forbids, one revision per unresolved conflict.
    const agreed = pruneShelf({ ...merged, rev: Math.max(merged.rev, e.rev) }, Date.now());
    applyShelf(agreed);
    const retry = { ...agreed, rev: agreed.rev + 1 };
    try {
      if (!(await pushShelf(serializeShelf(retry), retry.rev))) return false;
      setShelfRev(retry.rev);
      taken();
      return true;
    } catch {
      /* still contended — the merge is on disk; the next change reconciles it */
      return false;
    }
  }
}

/**
 * The Library's answer to the age hold (syncHold.ts `age_unknown`).
 *
 * An account from before the age gate has never said how old it is, and the server refuses
 * its library writes until it does. The library helpers are raw fetches, so unlike the
 * community client they never raise the birth-year prompt themselves — and there is no
 * Settings control to send the player to. So the Library asks here, on the player's own
 * tap, and on a granted answer pushes the shelf straight away: that push is what clears
 * the hold (noteLibraryPush on its 2xx), so the line goes the moment the account is
 * allowed to hold a library, rather than after whatever change happens next.
 */
export async function answerAgeHold(): Promise<boolean> {
  if (!(await askAgeGate())) return false;
  return uploadShelf(localShelf());
}

/** The server took a document: the account's shelf is on the server, so the hold, if
 *  any, is over and the next sign-out may purge (state/accountScope). The hold also
 *  stands for scans still waiting under the account's name, and releasing it here does
 *  not lose them: the sign-out asks what waits and holds again for it (scanSync). */
function taken(): void {
  accountScope.releaseLibrary(useCommunityAuth.getState().user?.username ?? null);
}

/** Why an upload that resolved false did not land, in the flush's terms: a consent
 *  refusal is recorded by the push helpers (syncHold) and is the one failure the next
 *  sign-in cannot fix on its own. */
const refused = (): FlushResult => (libraryHold() !== null ? "blocked" : "failed");

/**
 * The hook's bookkeeping, as plain refs — the same shape as the practice sync's
 * (state/usePracticeSync SyncRefs), and for the same reason: the transport is written
 * against these rather than against React state so the flusher the hook installs can
 * be driven without mounting anything, and a regression in its "restored yet?" gate or
 * its purge answer is something a test can see.
 */
export interface ShelfSyncRefs {
  /** The token whose pull has landed. Pushing is gated on this so an empty device never
   *  overwrites the account's library before hearing what is in it. */
  restoredFor: { current: string | null };
  /** The signature of the last document a push STARTED with (see `inflight`). */
  lastSig: { current: string | null };
  /** The upload on the wire right now, if any. `lastSig` is recorded when a push STARTS,
   *  so on its own it says an upload was begun, not that it landed — and the sign-out's
   *  flush must not read "signature matches" as "the server has it" while the request is
   *  still out. It waits on this instead. */
  inflight: { current: Promise<boolean> | null };
}

export const newShelfRefs = (): ShelfSyncRefs => ({
  restoredFor: { current: null },
  lastSig: { current: null },
  inflight: { current: null },
});

/** Start an upload and remember it until it settles. Never rejects. */
export function sendShelf(doc: ShelfDoc, refs: ShelfSyncRefs): Promise<boolean> {
  const p: Promise<boolean> = uploadShelf(doc)
    .catch(() => false)
    .finally(() => {
      if (refs.inflight.current === p) refs.inflight.current = null;
    });
  refs.inflight.current = p;
  return p;
}

/**
 * Push the shelf if it has changed since the last push began. Resolves with whether the
 * server took it, or null when there was nothing to send — including before the restore
 * for this token, when there is nothing it would be safe to send.
 */
export async function pushIfChanged(token: string, refs: ShelfSyncRefs): Promise<boolean | null> {
  if (refs.restoredFor.current !== token) return null;
  const doc = localShelf();
  const sig = shelfSignature(doc);
  if (sig === refs.lastSig.current) return null;
  // Record the LOCAL signature, not the uploaded document's. Uploading prunes expired
  // graves and orphaned stamps, so the two differ whenever there is anything to
  // prune — and remembering the pruned one would leave local state looking changed
  // forever, pushing twice for every edit the player makes.
  refs.lastSig.current = sig;
  // Forget the signature again if the upload did not land, so the next change re-pushes.
  // `uploadShelf` RESOLVES false for a soft failure rather than throwing (only an
  // unexpected error rejects), so this used to be dead for the one case it was written
  // for: an edit made just before the phone lost its network was recorded as pushed and
  // then never retried until the player happened to organise something else, or relaunched.
  const ok = await sendShelf({ ...doc, rev: Math.max(doc.rev, shelfRev()) }, refs);
  if (!ok) refs.lastSig.current = null;
  return ok;
}

/**
 * The sign-out's flush: the same push, now, outside the debounce — after waiting for one
 * already on the wire, whose outcome is the answer for everything it carried. Before the
 * restore for this token the device may be BEHIND the account, and a push would tell it
 * it has no library; "failed" keeps the local copy instead. `cancelDebounce` drops a push
 * that is scheduled but not yet started: this one supersedes it.
 */
export function makeShelfFlusher(token: string, refs: ShelfSyncRefs, cancelDebounce: () => void): Flusher {
  return async () => {
    if (refs.restoredFor.current !== token) return "failed";
    cancelDebounce();
    const pending = refs.inflight.current;
    if (pending && !(await pending)) return refused();
    const ok = await pushIfChanged(token, refs);
    if (ok === null) return "nothing";
    return ok ? "synced" : refused();
  };
}

/** Registered by the mounted hook while it is signed in and restored. */
let flusher: Flusher | null = null;

/** Test seam. */
export function _setShelfFlusherForTests(f: Flusher | null): void {
  flusher = f;
}

/** Upload whatever the account has not taken, now, and say whether it landed — the
 *  sign-out's call (see state/syncFlush for the contract and the deadline). */
export const flushShelfSync = (timeoutMs = 5000): Promise<FlushResult> => boundedFlush(flusher, timeoutMs);

export function useShelfSync(): void {
  const token = useCommunityAuth((s) => s.token);
  const refs = useRef(newShelfRefs()).current;
  const { restoredFor, lastSig } = refs;
  const send = (doc: ShelfDoc): Promise<boolean> => sendShelf(doc, refs);

  useEffect(() => {
    if (!token) {
      restoredFor.current = null;
      lastSig.current = null;
      markSettled(); // signed out: there is no account to wait for
      return;
    }
    if (restoredFor.current === token) return;
    let cancelled = false;
    let retry: number | undefined;

    const attempt = async (): Promise<void> => {
      // Filing this device's scans into the account, and shipping their bytes, answers the
      // claim prompt on the student's behalf: on a shared iPad those scans may be the last
      // person's, and until the question is answered nobody knows whose account they belong
      // in. So hold both halves — the listener below re-runs this once it is answered, and
      // answering "no" purges them, leaving nothing to file.
      const mine = accountScope.pendingClaim() === null;
      if (mine) backfill();
      const remote = await fetchShelf();
      if (cancelled || useCommunityAuth.getState().token !== token) return;
      if (!remote) {
        // Could be a genuinely empty shelf, or a server that can't answer. Both are
        // survivable — this device's library is intact and it pushes what it has — but
        // only the first should stop us retrying, and they are indistinguishable here.
        // So: seed the account from local state now, and let the next change re-push if
        // that upload failed too.
        const seeded = await send(localShelf());
        if (cancelled) return;
        restoredFor.current = token;
        // Only claim the account has this if it took it — see `flush` for why a signature
        // recorded against a push that never landed is an edit nothing retries.
        lastSig.current = seeded ? shelfSignature(localShelf()) : null;
        markSettled();
        return;
      }
      const merged = mergeShelf(localShelf(), parseShelf(remote.doc));
      // The server's rev is authoritative about how far the conversation has got, even
      // when this device has been away and its own copy is behind.
      const agreed = { ...merged, rev: Math.max(merged.rev, remote.rev) };
      applyShelf(agreed);
      setShelfRev(agreed.rev);
      restoredFor.current = token; // pushes may flow now
      markSettled();
      // …and now the pages. Deliberately after the shelf has landed and settled: the sweep
      // moves megabytes, and the folders and order must be right long before it finishes.
      // Fire-and-forget, because nothing in the library waits on it — a scan that hasn't
      // arrived yet is a tile that says so.
      if (mine) void sweepScans();
      const pushed = await send(agreed);
      // Read local state back rather than trusting `agreed`: the merge was applied to the
      // stores, and the player may have organised something while the push was in flight.
      // …and only when the server took it, for the same reason as the seed above.
      if (!cancelled) lastSig.current = pushed ? shelfSignature(localShelf()) : null;
    };

    void attempt().catch(() => {
      if (!cancelled) retry = window.setTimeout(() => void attempt(), RESTORE_RETRY_MS);
    });
    // The claim being answered is the moment the scans above become somebody's, so run the
    // pass again then. Fires only when a claim was actually raised.
    const unsubClaim = accountScope.onClaimChange(() => {
      if (!cancelled && accountScope.pendingClaim() === null) void attempt();
    });
    return () => {
      cancelled = true;
      unsubClaim();
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [token, refs]);

  // Push: any organisation change uploads a fresh document (debounced, de-duplicated by
  // signature), but only after the restore for this token.
  useEffect(() => {
    if (!token) return;
    let timer: number | undefined;
    let sweep: number | undefined;
    const cancelDebounce = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const flush = (): Promise<boolean | null> => pushIfChanged(token, refs);
    const schedule = (): void => {
      if (restoredFor.current !== token) return;
      cancelDebounce();
      timer = window.setTimeout(() => void flush(), PUSH_DEBOUNCE_MS);
    };
    flusher = makeShelfFlusher(token, refs, cancelDebounce);
    const unsubFolders = useLibraryFolders.subscribe(schedule);
    const unsubTitles = useDocTitles.subscribe(schedule);
    const unsubSheets = useGeneratedSheets.subscribe(schedule);
    // Importing a scan or pinning a piece writes the manifest, which is not a zustand
    // store — so those two announce themselves on the window instead of being polled.
    // A scan arriving is also the moment to send its bytes: the sweep used to run once
    // per restore only, so a scan imported after launch lived on this device alone until
    // the next launch — and a sign-out in between destroyed the only copy. Still a sweep
    // (it asks the account what it lacks), just prompted by the import as well; gated on
    // `sweepDue` so the sweep's own announcement of a landed upload does not start another.
    const onPiece = (): void => {
      schedule();
      if (restoredFor.current !== token || accountScope.pendingClaim() !== null || !sweepDue()) return;
      if (sweep !== undefined) window.clearTimeout(sweep);
      sweep = window.setTimeout(() => void sweepScans(), PUSH_DEBOUNCE_MS);
    };
    window.addEventListener("tentacle:shelf-piece", onPiece);
    // Leaving the app must not strand a pending debounce: iOS may never run that timer.
    const onHide = (): void => {
      if (document.visibilityState === "hidden") {
        cancelDebounce();
        void flush();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      flusher = null;
      cancelDebounce();
      if (sweep !== undefined) window.clearTimeout(sweep);
      unsubFolders();
      unsubTitles();
      unsubSheets();
      window.removeEventListener("tentacle:shelf-piece", onPiece);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [token, refs]);
}
