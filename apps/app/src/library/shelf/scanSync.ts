import {
  deleteScan,
  discardFetched,
  fetchScan,
  listScans,
  uploadScan,
  type UploadResult,
} from "../../api/scans.ts";
import type { ConsentRequirement } from "../../api/community.ts";
import { accountScope } from "../../state/accountScope.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { parkedScans, useImports, type SavedImport } from "../../state/useImports.ts";
import { notify } from "../../ui/notices.ts";
import { libraryHold, libraryHoldCopy } from "../syncHold.ts";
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

/**
 * The most the server will store for one scan — its `TENTACLE_MAX_SCAN_BYTES` default.
 * Copied here so the reader's "Send to your account" row can say a scan cannot be sent
 * BEFORE the player waits through a 100 MB upload that ends in a 413. A server configured
 * lower still answers 413, which the send reports the same way; this only saves the wait
 * in the common case.
 */
export const SERVER_SCAN_MAX = 100 * 1024 * 1024;

/** How the reader's "Send to your account" row should look for the open scan. */
export interface SendRowState {
  /** The row is there at all: the scan is over the auto-upload threshold — the sweep
   *  will never send it unasked — this device is signed in, and the account does not
   *  hold it yet. A scan the sweep handles, or one already on the account, has no row. */
  visible: boolean;
  /** Over the server's ceiling: the row explains instead of offering. */
  tooBig: boolean;
  /** The server refuses this account's library until consent lands (library/syncHold):
   *  the row explains instead of offering, in the hold's own words (`sendHoldHint`). */
  held: boolean;
  /** Tappable: visible, sendable, online, not held, and not already on its way. */
  enabled: boolean;
}

/**
 * The row's visibility and state, as a pure decision so the rule is testable without
 * mounting the reader. `online` is the app's reachability signal (state/useConnectivity),
 * not merely the link: a row that starts a 40 MB upload on a captive portal would sit
 * at "Sending…" until the deadline. `held` is `libraryHold() !== null`: the sweep's own
 * pushes have already been refused until a parent (or a birth year) answers for the
 * account, so a tap here would be a 40 MB upload ending in the same 403.
 */
export function sendRowState(
  scan: { byteSize: number } | null | undefined,
  signedIn: boolean,
  onAccount: boolean,
  online: boolean,
  sending: boolean,
  held = false,
  max: number = AUTO_UPLOAD_MAX,
  ceiling: number = SERVER_SCAN_MAX,
): SendRowState {
  const visible = !!scan && scan.byteSize > max && signedIn && !onAccount;
  const tooBig = visible && scan.byteSize > ceiling;
  return { visible, tooBig, held: visible && held, enabled: visible && !tooBig && !held && online && !sending };
}

/**
 * The row's hint while the account's library is on hold — a phrase, not the Library's
 * full sentence (`libraryHoldCopy`), because the hint sits beside the row's label in a
 * menu that has no room for a line of prose. The Library, one tap away, has the sentence
 * and the birth-year button. Fixed English strings on purpose, like every other hint in
 * that menu: each has a dictionary entry in every locale.
 */
export function sendHoldHint(hold: ConsentRequirement): string {
  return hold === "age_unknown" ? "needs your birth year" : "until a parent approves";
}

/** The size the row names, in whole megabytes — rounded up, so a 25.2 MB scan never
 *  reads "25 MB" beside a rule that sends 25 MB scans by itself. */
export const wholeMb = (bytes: number): number => Math.ceil(bytes / (1024 * 1024));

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

/** Why a send did not land, beyond what the upload itself says: `busy` is an upload of
 *  this same scan already on the wire, `missing` a row whose file is not on the device. */
export type SendResult = UploadResult | "busy" | "missing";

/**
 * Send one scan's bytes to the account, and say what happened.
 *
 * Reads through `readBytes`, which is the no-base64 path — the whole file arrives as one
 * ArrayBuffer instead of four copies and a per-byte loop. The sweep only needs a yes or
 * no (`pushScan`); the reader's "Send to your account" row is a deliberate act by the
 * player, who is owed the reason when it fails — out of room on the account is something
 * they can do something about, a dead network is something they can wait out.
 */
export async function sendScan(scan: SavedImport): Promise<SendResult> {
  if (inFlight.has(scan.id)) return "busy";
  inFlight.add(scan.id);
  try {
    const bytes = await useImports.getState().readBytes(scan.id);
    // The row exists but the file doesn't — storage was cleared, or the import half
    // failed. Nothing to send, and nothing to fix here.
    if (!bytes || !bytes.length) return "missing";
    const result = await uploadScan(scan.id, bytes);
    if (result !== "ok") return result;
    // …into the set for the session that sent it; a sign-out mid-upload does not credit
    // the next account with the file.
    if (current()) stored.add(scan.id);
    announce();
    return "ok";
  } catch {
    return "failed";
  } finally {
    inFlight.delete(scan.id);
  }
}

/** The sweep's view of `sendScan`: did the account take it. */
export async function pushScan(scan: SavedImport): Promise<boolean> {
  return (await sendScan(scan)) === "ok";
}

/**
 * The one line the player sees after tapping "Send to your account", per outcome.
 * Fixed English sentences on purpose (ui/notices.ts): each has a dictionary entry in
 * every locale, so the notice bar's exact-match translator renders it. `busy` says
 * nothing — the upload it collided with will report for both. `consent` is the hold's
 * own sentence (library/syncHold): the server refused on a good connection, and "check
 * your connection" sent the player to the wifi settings for something a parent has to
 * answer. `hold` is what the server said it is waiting on — `libraryHold()`, which the
 * upload that just came back has set; a refusal with no hold on record is read as the
 * parental one, the answer the server gives an under-13 it knows the age of.
 */
export function sendOutcomeCopy(result: SendResult, hold: ConsentRequirement | null = libraryHold()): string | null {
  switch (result) {
    case "ok":
      return "Sent to your account.";
    case "quota":
      return "Your account is out of room for scans.";
    case "too-big":
      return "That scan is too large for your account.";
    case "consent":
      return libraryHoldCopy(hold ?? "parental_consent_required");
    case "unavailable":
      return "Scan storage isn't available right now — try again later.";
    case "missing":
      return "That scan is no longer on this device.";
    case "busy":
      return null;
    default:
      return "Couldn't send that scan — check your connection and try again.";
  }
}

/** The progress line for a send under way. Fixed English, like the outcomes above. */
export const SENDING_COPY = "Sending that scan to your account…";

/**
 * The reader's deliberate send: say it has started, upload, then tell the player how
 * it went — all through the app-wide notice, under one key per scan so each line takes
 * the last one's place. The tap closes the menu, and a 40 MB upload can take minutes;
 * the row's own "Sending…" hint sits behind that closed menu, so without the first
 * notice nothing on screen said anything was happening. It stays until the outcome
 * replaces it (no lifetime of its own — a long upload must not outlast its progress
 * line), and a second tap that finds the upload already on its way re-shows it rather
 * than saying nothing: the in-flight send reports for both. Never rejects — `sendScan`
 * already folds every failure into a result.
 */
export async function sendScanFromReader(scan: SavedImport): Promise<SendResult> {
  const key = `scan-send:${scan.id}`;
  notify({ text: SENDING_COPY, key, ttlMs: null });
  const result = await sendScan(scan);
  if (result === "busy") return result;
  const text = sendOutcomeCopy(result);
  if (text) notify({ text, key });
  return result;
}

/**
 * Reconcile this device's scans with the account's.
 *
 * Sends anything the account lacks and this device holds, smallest first — so a library of
 * forty ordinary parts is not stuck behind one enormous one, and an interrupted sweep has
 * still delivered the most pieces it could.
 *
 * Returns the ids left unsent because they are over the auto threshold. The reader is
 * where those are surfaced — its menu offers "Send to your account" for exactly the scans
 * this sweep leaves (`sendRowState`) — so a caller may ignore the list.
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
