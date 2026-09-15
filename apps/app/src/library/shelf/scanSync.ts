import { deleteScan, discardFetched, fetchScan, listScans, uploadScan } from "../../api/scans.ts";
import { accountScope } from "../../state/accountScope.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { parkedScans, useImports, type SavedImport } from "../../state/useImports.ts";
import { notePiece, pieceManifest } from "./shelfPieces.ts";
import type { ShelfPiece } from "./shelfDoc.ts";

/**
 * Getting a scan's PAGES to the account, and back down to another device.
 *
 * The shelf carries what a scan IS; this carries the file. Kept apart from shelfSync.ts
 * because the two behave nothing alike: a shelf document is small, changes constantly, and
 * is pushed on a debounce, while a scan is megabytes, never changes at all (its id is the
 * hash of its own bytes), and only ever needs to move once per device.
 *
 * THE UPLOAD IS A SWEEP, NOT AN EVENT. Uploading on import would be the obvious hook and
 * would miss almost everything: a library built before this shipped, a scan imported
 * offline, a device that ran out of battery mid-upload. So the sweep asks the account what
 * it already has and sends the difference — which makes it idempotent, resumable, and
 * correct after any interruption, at the cost of one cheap request. An import does prompt
 * a sweep (shelfSync listens for the piece), but it is the same sweep: running only at
 * launch left every scan imported since on this device alone, and a sign-out took it.
 *
 * BIG SCANS WAIT TO BE ASKED. Anything past `AUTO_UPLOAD_MAX` is left for the player to
 * send deliberately, because a sixty-page scan is a long upload and a school's wifi is not
 * the place to start one unbidden. Everything below it goes quietly.
 */

/** Upload without asking below this; above it, wait for the player to say so. Chosen to
 *  cover ordinary sheet music comfortably — a resampled scan is well under it — while
 *  leaving the genuinely enormous imports as a deliberate act. */
export const AUTO_UPLOAD_MAX = 25 * 1024 * 1024;

/** Scans currently uploading, so a sweep landing on top of a slow one doesn't start it
 *  twice. Module-level rather than in a store: it is transport bookkeeping, and nothing
 *  renders from it. */
const inFlight = new Set<string>();

/** Scan ids the account is known to hold, refreshed by each sweep. Read by the library to
 *  tell "on your other device, and retrievable" from "on your other device, and not
 *  uploaded yet" — a distinction the player can act on. */
let stored = new Set<string>();

/**
 * The session `stored` (and `tried`, below) were learned for. Both are process-wide and
 * a sweep is the only thing that refreshes them, so without this they outlived the
 * account they described: the next person to sign in on the device inherited the last
 * one's set until their own sweep landed. Scan ids are content hashes, so a part two
 * students in the same class both import has one id — and a sign-out before that sweep
 * read "the account has it" off the previous student's set and let the purge take the
 * only copy the new account had ever seen. A set learned for another token is nothing
 * learned: an unswept session errs towards "not sent", which is the safe direction for
 * everything that consults it.
 */
let storedFor: string | null = null;
const NONE: ReadonlySet<string> = new Set();
const current = (): boolean => storedFor !== null && storedFor === useCommunityAuth.getState().token;
/** What the signed-in account is known to hold — nothing, until a sweep has asked it. */
export const knownScans = (): ReadonlySet<string> => (current() ? stored : NONE);

export const accountHasScan = (scanId: string): boolean => knownScans().has(scanId);

/** Announce that retrievability changed, so an open library re-renders. Shares the shelf's
 *  event rather than inventing a second one — every listener wants both. */
function announce(): void {
  try {
    window.dispatchEvent(new Event("tentacle:shelf-piece"));
  } catch {
    /* no window (tests) */
  }
}

/**
 * Send one scan's bytes to the account.
 *
 * Reads through `readBytes`, which is the no-base64 path — the whole file arrives as one
 * ArrayBuffer instead of four copies and a per-byte loop.
 */
export async function pushScan(scan: SavedImport): Promise<boolean> {
  if (inFlight.has(scan.id)) return false;
  inFlight.add(scan.id);
  try {
    const bytes = await useImports.getState().readBytes(scan.id);
    // The row exists but the file doesn't — storage was cleared, or the import half
    // failed. Nothing to send, and nothing to fix here.
    if (!bytes || !bytes.length) return false;
    const result = await uploadScan(scan.id, bytes);
    if (result !== "ok") return false;
    // …into the set for the session that sent it; a sign-out mid-upload does not credit
    // the next account with the file.
    if (current()) stored.add(scan.id);
    announce();
    return true;
  } catch {
    return false;
  } finally {
    inFlight.delete(scan.id);
  }
}

/**
 * Reconcile this device's scans with the account's.
 *
 * Sends anything the account lacks and this device holds, smallest first — so a library of
 * forty ordinary parts is not stuck behind one enormous one, and an interrupted sweep has
 * still delivered the most pieces it could.
 *
 * Returns the ids left unsent because they are over the auto threshold, so the caller can
 * surface them rather than having them silently never arrive.
 */
/**
 * What a sweep would send, given what is here and what the account already has.
 *
 * Pure, so the rules can be tested without a network or a filesystem — which they need to
 * be, because both of them are quietly load-bearing. Smallest first means a library of
 * forty ordinary parts is never stuck behind one enormous one, and an interrupted sweep
 * has still delivered as many pieces as it could rather than as few.
 */
export function planSweep(
  here: readonly SavedImport[],
  stored: ReadonlySet<string>,
  max: number = AUTO_UPLOAD_MAX,
): { queue: SavedImport[]; oversize: string[] } {
  const missing = here.filter((s) => !stored.has(s.id));
  return {
    queue: missing.filter((s) => s.byteSize <= max).sort((a, b) => a.byteSize - b.byteSize),
    oversize: missing.filter((s) => s.byteSize > max).map((s) => s.id),
  };
}

/** What the last sweep tried to send, landed or not. A scan it could not send (the
 *  server refusing the account's writes, a file that would not read) is not sent by
 *  trying again four seconds later, and the sweep announces itself like an import does
 *  — so an import-time sweep is only due for a scan no sweep has tried yet. */
let tried = new Set<string>();

/** Whether this device holds a scan the account is not known to AND no sweep has tried
 *  to send — what an import-time sweep is for. False right after a sweep, landed or
 *  not, which is what stops the sweep's own announcement from starting another. */
export const sweepDue = (): boolean => {
  const attempted = current() ? tried : NONE;
  return planSweep(useImports.getState().list, knownScans()).queue.some((s) => !attempted.has(s.id));
};

/**
 * The scans only this device holds, as far as it knows: everything the account is not
 * known to have, the oversize ones included. `stored` is only as fresh as the last sweep
 * — with none this session it is empty and every scan counts — which errs the right
 * way: the caller is the sign-out, deciding what it may destroy.
 */
export function unsentScans(here: readonly SavedImport[], stored: ReadonlySet<string>): Set<string> {
  return new Set(here.filter((s) => !stored.has(s.id)).map((s) => s.id));
}

/**
 * Set aside, for the signed-in account, every scan it has not taken — the sign-out's
 * move (state/useCommunityAuth), whatever the shelf document's flush answered: the
 * document says what the account HAS, and the bytes travel on this sweep's own clock.
 * The rows leave the device's list for the account's own scope and the bytes stay put;
 * the purge that follows spares them by id (library/purgeLibrary), and they are listed
 * and swept again when this account signs back in. Must run while the scope and the
 * token are still the account's. Answers whether anything now waits under the account's
 * name — this call's or an earlier sign-out's — so the caller can hold the library for
 * it: clearAccount keeps the parked rows only under the hold.
 */
export function parkUnsentScans(): boolean {
  const imports = useImports.getState();
  imports.park(unsentScans(imports.list, knownScans()));
  const owner = accountScope.owner();
  return owner !== null && parkedScans(owner).length > 0;
}

/** The sweep under way, if any, and whether one was asked for while it ran. */
let sweeping: Promise<{ sent: number; oversize: string[] }> | null = null;
let again = false;

/**
 * Reconcile this device's scans with the account's — one sweep at a time. A sweep asked
 * for while one is running (an import landing mid-sweep, the sweep's own announcements)
 * does not start a second one alongside it: the first sweep planned its queue before
 * the new scan existed, so the request is remembered and one more sweep follows the
 * running one. Two at once would upload in parallel, which is what the one-at-a-time
 * rule below exists to prevent.
 */
export function sweepScans(): Promise<{ sent: number; oversize: string[] }> {
  if (sweeping) {
    again = true;
    return sweeping;
  }
  sweeping = sweepOnce().finally(() => {
    sweeping = null;
    if (again) {
      again = false;
      void sweepScans();
    }
  });
  return sweeping;
}

async function sweepOnce(): Promise<{ sent: number; oversize: string[] }> {
  const token = useCommunityAuth.getState().token;
  const index = await listScans();
  if (!index) return { sent: 0, oversize: [] }; // signed out, offline, or no scan storage
  // The index is the answer for the session that asked; if that session ended while
  // the request was out, it describes nobody who is signed in now.
  if (token === null || useCommunityAuth.getState().token !== token) return { sent: 0, oversize: [] };
  stored = new Set(index.scans.map((s) => s.scan_id));
  storedFor = token;
  const { queue, oversize } = planSweep(useImports.getState().list, stored);
  // Claimed BEFORE the announcement below, which the shelf sync hears like an import.
  tried = new Set(queue.map((s) => s.id));
  announce();

  let sent = 0;
  for (const scan of queue) {
    // One at a time. These are megabytes each on a device that may be on a phone network,
    // and a burst of parallel uploads is how you get every one of them timing out.
    if (await pushScan(scan)) sent++;
  }
  return { sent, oversize };
}

/** A `SavedImport` reconstructed from the account's record of it, for a device that is
 *  about to receive the file. Every field the reader needs was carried in the manifest
 *  precisely so this needs no re-measuring. */
function metaFor(piece: ShelfPiece): Omit<SavedImport, "addedAt"> | null {
  const scan = piece.scan;
  if (!scan) return null;
  return {
    id: scan.id,
    kind: "pdf",
    title: piece.title || scan.title,
    composer: piece.composer ?? scan.composer,
    source: scan.source,
    ext_id: scan.ext_id,
    workUid: scan.workUid,
    externalUrl: scan.externalUrl,
    license: scan.license,
    byteSize: scan.byteSize,
    pageCount: scan.pageCount,
    intrinsicW: scan.intrinsicW,
    intrinsicH: scan.intrinsicH,
  };
}

/**
 * Bring one scan down onto this device, so a tile that could only be looked at opens.
 *
 * The id is the hash of the file's bytes, so what arrives lands on exactly the doc key the
 * shelf already filed — its folder, its name, its place in the order and its annotations
 * are all waiting for it. Nothing has to be re-associated.
 */
export async function pullScan(scanId: string): Promise<boolean> {
  const piece = pieceManifest().pieces[`scan:${scanId}`];
  const meta = piece ? metaFor(piece) : null;
  if (!meta) return false;
  if (inFlight.has(scanId)) return false;
  inFlight.add(scanId);
  try {
    const fetched = await fetchScan(scanId);
    if (!fetched) return false;
    const imports = useImports.getState();
    const saved =
      fetched.kind === "file"
        ? await imports.addFile(meta, fetched.uri)
        : await imports.add(meta, base64Of(fetched.bytes));
    await discardFetched(fetched);
    if (!saved) return false;
    // It is genuinely here now — re-record it so the account's stamp reflects that this
    // device holds it, and so a later delete on this device buries it properly.
    notePiece(piece as ShelfPiece, piece.addedAt || Date.now());
    announce();
    return true;
  } catch {
    return false;
  } finally {
    inFlight.delete(scanId);
  }
}

/** Base64 for the web import route only. Never reached on a device — `fetchScan` returns a
 *  file path there, precisely so this conversion never happens on the platform where it
 *  would matter. */
function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000; // well under the argument limit for String.fromCharCode
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Withdraw a scan from the account (the player deleted it). Best-effort: the local delete
 *  has already happened and the shelf's grave is what actually stops it coming back. */
export async function forgetScan(scanId: string): Promise<void> {
  stored.delete(scanId);
  await deleteScan(scanId).catch(() => false);
}
