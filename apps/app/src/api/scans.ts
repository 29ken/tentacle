import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { consentRequirementOf, noteLibraryPush } from "../library/syncHold.ts";
import { REQUEST_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, apiBaseUrl, authToken, requestDeadline } from "./client.ts";

/**
 * Scan PDF sync (`/library/scans`).
 *
 * The shelf sync carries everything *about* an imported scan — its title, its folder, its
 * place in the order. These calls carry the file, which is what turns a tile the second
 * device can only look at into a score it can open.
 *
 * EVERY READ FAILS SOFT. Reading sheet music is local-first: the device holds the real
 * file and the account is a mirror. Signed out, on a plane, or talking to a server with no
 * bucket configured, the player must still open the scans they already have — so an
 * unreachable server degrades to "no remote half this time", never to an error the library
 * has to render.
 *
 * BYTES NEVER CROSS THE BRIDGE AS BASE64, in either direction. That route costs four full
 * copies of the file and a per-byte loop, and it froze the app on a 40 MB scan (see
 * state/fileBytes.ts). Uploads send the raw bytes the imports store already reads without
 * base64; downloads go through Capacitor's native `downloadFile`, which writes straight to
 * disk and never materialises the file in JS at all.
 *
 * EVERY FETCH HAS A DEADLINE. These are raw fetches, not `request()`, so they got none of
 * its — and a captive portal accepts the connection and answers nothing, ever. The library
 * holds its "fetching" spinner on the pull and the sweep waits on each upload in turn, so
 * one that never returned was a spinner, or a sweep, that never ended. The native download
 * takes no signal, so it is raced against the same ceiling instead: iOS bounds a stalled
 * transfer itself, Android's WebView download does not, and a device — the path a real
 * player's pull takes — is exactly where the spinner sat.
 */

/**
 * The ceiling for moving one scan's bytes, in either direction. Longer than the plain
 * upload one on purpose: the server reads a scan PUT for up to SCAN_READ_S (180 s, sized
 * for its largest file on a slow uplink) and only then stores it, so a client that gave up
 * at 180 s would abandon uploads the server was about to accept. Half a minute past the
 * server's own limit covers the store and the answer; past that the server has already
 * let go, and waiting longer cannot succeed.
 */
export const SCAN_TRANSFER_TIMEOUT_MS = UPLOAD_TIMEOUT_MS + 30_000;

/** The native download, or `null` once the transfer ceiling has passed without it. The
 *  download itself cannot be cancelled (no signal to give it); the wait can. */
export function withinTransferCeiling<T>(download: Promise<T>): Promise<T | null> {
  let id: ReturnType<typeof setTimeout> | undefined;
  const ceiling = new Promise<null>((resolve) => {
    id = setTimeout(() => resolve(null), SCAN_TRANSFER_TIMEOUT_MS);
  });
  return Promise.race([download, ceiling]).finally(() => clearTimeout(id));
}

/** One stored scan, as the server's index reports it. */
export interface RemoteScan {
  scan_id: string;
  bytes: number;
  created_at: string;
}

export interface ScanIndex {
  scans: RemoteScan[];
  used_bytes: number;
  quota_bytes: number;
}

/** What this account has stored, and how much room is left. `null` covers every "no
 *  remote half" case — signed out, offline, or a server without scan storage. */
export async function listScans(): Promise<ScanIndex | null> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/library/scans`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as ScanIndex;
    return Array.isArray(body?.scans) ? body : null;
  } catch {
    return null;
  } finally {
    deadline.cancel();
  }
}

/** Why an upload didn't happen, when it matters to the caller. `quota` is the one the
 *  player can act on; `consent` is the server refusing this account's library until a
 *  parent (or a birth year) answers for it — not "try again", and not the connection,
 *  which is what `failed` means; `unavailable` is the store itself being down. */
export type UploadResult = "ok" | "quota" | "too-big" | "consent" | "unavailable" | "failed";

/**
 * Store this account's copy of one scan.
 *
 * The body is the raw PDF rather than a form part: the caller already holds the bytes, and
 * wrapping them in multipart would mean another full copy of a multi-megabyte buffer on
 * the one path most careful about exactly that.
 */
export async function uploadScan(scanId: string, bytes: Uint8Array): Promise<UploadResult> {
  let token: string | null;
  try {
    token = await authToken();
  } catch {
    return "unavailable";
  }
  if (!token) return "unavailable";
  const deadline = requestDeadline(SCAN_TRANSFER_TIMEOUT_MS);
  try {
    const res = await fetch(`${apiBaseUrl()}/library/scans/${encodeURIComponent(scanId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf", Authorization: `Bearer ${token}` },
      // Copy into a fresh view so the body is a plain BufferSource — a Uint8Array widened
      // to ArrayBufferLike is not a valid BodyInit.
      body: new Uint8Array(bytes),
      signal: deadline.signal,
    });
    noteLibraryPush(res);
    if (res.ok) return "ok";
    // The consent refusal arrives on a perfectly good connection; folded into `failed`
    // it was reported as one, and the player was sent to check the wifi.
    if (consentRequirementOf(res)) return "consent";
    if (res.status === 503) return "unavailable";
    if (res.status === 413) {
      // The server distinguishes "this file is too big" from "you are out of room"; the
      // player can act on the second and not on the first.
      const detail = await res.text().catch(() => "");
      return detail.includes("space") ? "quota" : "too-big";
    }
    return "failed";
  } catch {
    return "failed"; // offline — the next sweep retries
  } finally {
    deadline.cancel();
  }
}

/** Drop this account's stored copy (the file on whichever device holds it is untouched). */
export async function deleteScan(scanId: string): Promise<boolean> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return false;
    const res = await fetch(`${apiBaseUrl()}/library/scans/${encodeURIComponent(scanId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    noteLibraryPush(res);
    return res.ok;
  } catch {
    return false;
  } finally {
    deadline.cancel();
  }
}

/** A scan downloaded to this device: a file path on native, raw bytes on the web. The two
 *  land in the imports store by different routes, and neither goes through base64. */
export type FetchedScan =
  | { kind: "file"; uri: string; path: string }
  | { kind: "bytes"; bytes: Uint8Array<ArrayBuffer> };

/**
 * Pull this account's copy of one scan onto this device.
 *
 * On a device the download is handed to Capacitor, which streams it to disk natively — the
 * file never exists in JS, which is what keeps a 60-page scan from being four copies in the
 * web content process before anything has looked at it. On the web there is no jetsam
 * killer and no native path, so the blob route is fine.
 *
 * Null for every failure, including "the account never stored it": the caller's answer is
 * the same in all of them — this device still cannot open that piece.
 */
export async function fetchScan(scanId: string): Promise<FetchedScan | null> {
  let token: string | null;
  try {
    token = await authToken();
  } catch {
    return null;
  }
  if (!token) return null;
  const url = `${apiBaseUrl()}/library/scans/${encodeURIComponent(scanId)}`;
  const headers = { Authorization: `Bearer ${token}` };

  if (Capacitor.isNativePlatform()) {
    try {
      // Cache, not Data: this is a copy of something the account holds, and the imports
      // store takes ownership of it immediately. If we die between the two, the system
      // reclaims it rather than leaving an orphan in the app's permanent storage.
      const path = `tentacle-scan-fetch/${scanId}.pdf`;
      const res = await withinTransferCeiling(
        Filesystem.downloadFile({
          url,
          headers,
          path,
          directory: Directory.Cache,
          recursive: true,
        }),
      );
      // Past the ceiling the answer is "not this time", not a second download over the
      // web route: on the slow uplink that stalled the first one, a second whole copy is
      // the one thing that cannot help, and the native transfer may yet finish into the
      // cache for the next pull.
      if (res === null) return null;
      const uri = res.path ?? (await Filesystem.getUri({ path, directory: Directory.Cache })).uri;
      if (uri) return { kind: "file", uri, path };
    } catch {
      /* fall through — a shell that refuses the native download still has the web route */
    }
  }

  // The transfer ceiling covers the body too, unlike `request()`'s: the bytes ARE the
  // answer here, and a download that stalls halfway is the same spinner as one that
  // never started.
  const deadline = requestDeadline(SCAN_TRANSFER_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: deadline.signal });
    if (!res.ok) return null;
    return { kind: "bytes", bytes: new Uint8Array(await res.arrayBuffer()) };
  } catch {
    return null;
  } finally {
    deadline.cancel();
  }
}

/** Clean up the staging copy once the imports store has taken the file. Best-effort:
 *  failing to tidy the cache is never worth failing an import over. */
export async function discardFetched(fetched: FetchedScan): Promise<void> {
  if (fetched.kind !== "file") return;
  try {
    await Filesystem.deleteFile({ path: fetched.path, directory: Directory.Cache });
  } catch {
    /* the system reclaims Cache anyway */
  }
}
