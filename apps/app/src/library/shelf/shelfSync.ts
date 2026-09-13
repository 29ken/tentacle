import { useEffect, useRef } from "react";
import { askAgeGate } from "../../api/community.ts";
import { ShelfConflict, fetchShelf, pushShelf } from "../../api/shelf.ts";
import { accountScope } from "../../state/accountScope.ts";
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
import { sweepScans } from "./scanSync.ts";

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
 * flushes.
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

export function useShelfSync(): void {
  const token = useCommunityAuth((s) => s.token);
  /** The token whose pull has landed. Pushing is gated on this so an empty device never
   *  overwrites the account's library before hearing what is in it. */
  const restoredFor = useRef<string | null>(null);
  const lastSig = useRef<string | null>(null);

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
        const seeded = await uploadShelf(localShelf());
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
      const pushed = await uploadShelf(agreed);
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
  }, [token]);

  // Push: any organisation change uploads a fresh document (debounced, de-duplicated by
  // signature), but only after the restore for this token.
  useEffect(() => {
    if (!token) return;
    let timer: number | undefined;
    const flush = (): void => {
      if (restoredFor.current !== token) return;
      const doc = localShelf();
      const sig = shelfSignature(doc);
      if (sig === lastSig.current) return;
      // Record the LOCAL signature, not the uploaded document's. Uploading prunes expired
      // graves and orphaned stamps, so the two differ whenever there is anything to
      // prune — and remembering the pruned one would leave local state looking changed
      // forever, pushing twice for every edit the player makes.
      lastSig.current = sig;
      // Forget the signature again if the upload did not land, so the next change re-pushes.
      // `uploadShelf` RESOLVES false for a soft failure rather than throwing (only an
      // unexpected error rejects), so this used to be dead for the one case it was written
      // for: an edit made just before the phone lost its network was recorded as pushed and
      // then never retried until the player happened to organise something else, or relaunched.
      void uploadShelf({ ...doc, rev: Math.max(doc.rev, shelfRev()) })
        .catch(() => false)
        .then((ok) => {
          if (!ok) lastSig.current = null;
        });
    };
    const schedule = (): void => {
      if (restoredFor.current !== token) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(flush, PUSH_DEBOUNCE_MS);
    };
    const unsubFolders = useLibraryFolders.subscribe(schedule);
    const unsubTitles = useDocTitles.subscribe(schedule);
    const unsubSheets = useGeneratedSheets.subscribe(schedule);
    // Importing a scan or pinning a piece writes the manifest, which is not a zustand
    // store — so those two announce themselves on the window instead of being polled.
    window.addEventListener("tentacle:shelf-piece", schedule);
    // Leaving the app must not strand a pending debounce: iOS may never run that timer.
    const onHide = (): void => {
      if (document.visibilityState === "hidden") {
        if (timer !== undefined) window.clearTimeout(timer);
        flush();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      unsubFolders();
      unsubTitles();
      unsubSheets();
      window.removeEventListener("tentacle:shelf-piece", schedule);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [token]);
}
