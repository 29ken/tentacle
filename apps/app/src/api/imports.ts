/**
 * User-imported scores (`/library/import`, `/library/imports`).
 *
 * The Library was read-only: you could open a file to play along with it, but the
 * MusicXML lived only on that device — it couldn't be saved to your repertoire,
 * attached to a class assignment, or reopened anywhere else. Importing stores it
 * server-side as an ordinary library score (`source: "user"`), so everything that
 * already works on a LibraryScore works on it.
 *
 * EVERY CALL HAS A DEADLINE. These are raw fetches, not `request()`, so they got none of
 * its — and a captive portal accepts the connection and answers nothing, ever. The
 * import is what the "Add to Library" sheet sits on with its spinner up, so one that
 * never returned was a sheet that never closed.
 */

import { libraryHoldCopy, noteLibraryPush } from "../library/syncHold.ts";
import {
  REQUEST_TIMEOUT_MS,
  UPLOAD_TIMEOUT_MS,
  apiBaseUrl,
  authToken,
  requestDeadline,
  type LibraryScore,
} from "./client.ts";

/** What the shared helper says for a server it could not reach — the import's failure is
 *  shown in the same place as every other, so it is worded (and translated) the same. */
const UNREACHABLE = "Can't reach the practice server. Check that it's running, and the server address in Settings.";

/** Upload a MusicXML/.mxl file and get back a real LibraryScore. Signed-in only —
 *  an import belongs to someone. */
export async function importScore(
  file: File,
  meta?: { title?: string; composer?: string; instrument?: string },
): Promise<LibraryScore> {
  const token = await authToken();
  if (!token) throw new Error("Sign in to import a score.");

  const form = new FormData();
  form.append("score", file);
  if (meta?.title) form.append("title", meta.title);
  if (meta?.composer) form.append("composer", meta.composer);
  if (meta?.instrument) form.append("instrument", meta.instrument);

  // A multipart body is an upload, so it takes the long ceiling, as it would through
  // `request()`. The rejection is reworded rather than passed through: a raw fetch's
  // "Failed to fetch" and the deadline's DOMException both reach the player's screen
  // through the import sheet's error line, and neither is written to be read there.
  const deadline = requestDeadline(UPLOAD_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}/library/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: deadline.signal,
    });
  } catch {
    throw new Error(UNREACHABLE);
  } finally {
    deadline.cancel();
  }
  noteLibraryPush(res);
  if (!res.ok) {
    // A consent refusal is worded for the social surfaces ("post, comment or follow");
    // say what it means for a library instead. Every other refusal is written to be
    // shown ("that doesn't look like MusicXML", "delete one first"), so surface it.
    const hold = res.headers.get("X-Consent-Required");
    if (res.status === 403 && (hold === "age_unknown" || hold === "parental_consent_required")) {
      throw new Error(libraryHoldCopy(hold));
    }
    const body = await res.text().catch(() => "");
    let detail = "";
    try {
      detail = (JSON.parse(body) as { detail?: string }).detail ?? "";
    } catch {
      /* not JSON */
    }
    throw new Error(detail || `Import failed (${res.status}).`);
  }
  return (await res.json()) as LibraryScore;
}

/** Your imported scores, newest first. [] when signed out or offline — the Library
 *  still works, it just doesn't show a section that isn't yours to see. */
export async function listImports(): Promise<LibraryScore[]> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return [];
    const res = await fetch(`${apiBaseUrl()}/library/imports`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    if (!res.ok) return [];
    return (await res.json()) as LibraryScore[];
  } catch {
    return [];
  } finally {
    deadline.cancel();
  }
}

export async function deleteImport(extId: string): Promise<boolean> {
  const token = await authToken();
  if (!token) return false;
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${apiBaseUrl()}/library/imports/${encodeURIComponent(extId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    return res.ok;
  } finally {
    deadline.cancel();
  }
}
