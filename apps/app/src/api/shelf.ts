import { noteLibraryPush } from "../library/syncHold.ts";
import { REQUEST_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, apiBaseUrl, authToken, requestDeadline } from "./client.ts";

/**
 * Library shelf sync (`/library/shelf`).
 *
 * The account's copy of how the player's library is *organised* — the folders, what is
 * filed where, the order of every shelf, the names they typed, the sheets they generated,
 * and the scans only one device holds. Two calls; `library/shelf/shelfSync.ts` owns when
 * they run and `shelfMerge.ts` owns what a merge means.
 *
 * THE READ FAILS SOFT, and that is the design rather than laziness. The library is a
 * local-first feature: the device holds the real shelf and the network is a mirror. Signed
 * out, on a plane, or talking to a server that predates this endpoint, the player must
 * still open their library and drag things around — so an unreachable server degrades to
 * "no remote half this time" rather than to an error the grid has to render.
 *
 * The push is the exception: its 409 carries the document that beat us, and the caller has
 * to act on it (merge and retry) or lose whichever device was slower.
 *
 * EVERY CALL HAS A DEADLINE. These are raw fetches, not `request()`, so they got none of
 * its — and a captive portal accepts the connection and answers nothing, ever. The age
 * line clears on the push its button makes, so a push that never returned left the line
 * up for good — no error, and every later tap waiting behind the first.
 */

/** The account's shelf, as the server holds it. `doc` is opaque JSON text — the device
 *  owns the schema (see shelfDoc.ts). */
export interface RemoteShelf {
  doc: string;
  rev: number;
  updated_at: string;
}

/** Thrown when the server holds a shelf at or beyond the rev we tried to write. Carries
 *  it, so the caller can merge and retry instead of making a second round trip for it. */
export class ShelfConflict extends Error {
  constructor(
    readonly doc: string | null,
    readonly rev: number,
  ) {
    super("the library changed on another device");
    this.name = "ShelfConflict";
  }
}

/**
 * This account's shelf. `null` covers every "no remote half" case — signed out, offline,
 * a server without a library DB, or simply never synced — because the caller does the
 * same thing in all of them: carry on with the local shelf.
 */
export async function fetchShelf(): Promise<RemoteShelf | null> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/library/shelf`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as RemoteShelf | null;
    return body && typeof body.doc === "string" ? body : null;
  } catch {
    return null;
  } finally {
    deadline.cancel();
  }
}

/**
 * Store this account's merged shelf.
 *
 * Returns false for the soft failures (signed out, offline, no library DB, a shelf too
 * large to store) and THROWS `ShelfConflict` for the one failure with a remedy.
 * Distinguishing them matters: retrying a soft failure achieves nothing, while not
 * retrying a conflict means one device's rename is gone for good.
 */
export async function pushShelf(doc: string, rev: number): Promise<boolean> {
  const token = await authToken();
  if (!token) return false;
  // The upload ceiling, not the plain one: the shelf carries every generated sheet along
  // with the folders, and a library that has been organised for a season is a document of
  // some size. Still bounded — the point is that nothing waits for ever.
  const deadline = requestDeadline(UPLOAD_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}/library/shelf`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ doc, rev }),
      signal: deadline.signal,
    });
  } catch {
    return false; // offline — the next change pushes again
  } finally {
    deadline.cancel();
  }
  noteLibraryPush(res);
  if (res.ok) return true;
  if (res.status !== 409) return false;
  // FastAPI wraps a raised HTTPException's payload in `detail`; a proxy or an older
  // server may hand back something else entirely, so read it defensively — a conflict we
  // can't parse still has to be a conflict, or the caller would treat a rejected write
  // as a successful one.
  try {
    const body = (await res.json()) as { detail?: { doc?: unknown; rev?: unknown } };
    const detail = body?.detail;
    throw new ShelfConflict(
      typeof detail?.doc === "string" ? detail.doc : null,
      typeof detail?.rev === "number" ? detail.rev : 0,
    );
  } catch (e) {
    if (e instanceof ShelfConflict) throw e;
    throw new ShelfConflict(null, 0);
  }
}
