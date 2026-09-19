/**
 * Annotation sync (`/library/marks/*`).
 *
 * Marks used to live only in the device's localStorage and file sandbox, so signing in on
 * a second device opened every piece blank — the markings were never account data, they
 * were device data that happened to belong to someone. These four calls are the account
 * half; `library/annot/markSync.ts` owns when they run and `markMerge.ts` owns what a
 * merge means.
 *
 * EVERY READ FAILS SOFT, and that is the design rather than laziness. Annotation is a
 * local-first feature: the device holds the real document, and the network is a mirror.
 * A player on a plane, on hotel wifi, or signed out must still be able to open a score and
 * write on it, so an unreachable server degrades to "no remote half this time" rather than
 * to an error the reader has to render. The push path is the exception — its 409 carries
 * the document that beat us and the caller has to act on it.
 *
 * EVERY CALL HAS A DEADLINE. These are raw fetches, not `request()`, so they got none of
 * its — and a captive portal accepts the connection and answers nothing, ever. The store
 * flushes the score being left before it reads the next, so a push that never returned
 * held the next score in `loading` for good: no marks, no pen, until the app was killed.
 * The document is the device's, so giving up costs nothing but the mirror this time.
 */

import { noteLibraryPush } from "../library/syncHold.ts";
import { REQUEST_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, apiBaseUrl, authToken, requestDeadline } from "./client.ts";

/** One score's stored markings, as the server holds them. `doc` is opaque JSON text —
 *  the device owns the schema (see markDoc.ts's forward-compatibility rule). */
export interface RemoteMarkDoc {
  score_id: string;
  doc: string;
  rev: number;
  updated_at: string;
}

/** A row of the index: what exists, and how current it is, without the documents. */
export interface RemoteMarkIndexRow {
  score_id: string;
  rev: number;
  updated_at: string;
}

/**
 * Thrown when the server no longer accepts a push from THIS BUILD.
 *
 * The compatibility path for a push without `base_rev` closed on a date (the server's
 * `LEGACY_MARKS_CUTOFF`), and from then on it answers 426 with the sentence the player
 * should read. That is not a soft failure: retrying it achieves nothing until the app is
 * updated, and returning `false` would leave the device pushing the same document on
 * every edit and every flush, for ever, with only the unsynced badge to say so. So it is
 * an error the sync lane handles once — see library/annot/markUpgrade.ts.
 */
export class MarksUpgradeRequired extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "MarksUpgradeRequired";
  }
}

/**
 * What the server says on a 426, and the client's copy of it. The client-side text is a
 * fallback for a 426 whose body did not parse — kept letter-for-letter equal to the
 * server's, because the dictionaries are keyed on this exact English sentence and a
 * different wording would show in English in every other language.
 */
export const MARKS_UPGRADE_DETAIL = "update Tentacle to keep your markings in sync";

/** Thrown when the server holds a newer document than the one we tried to write. Carries
 *  it, so the caller can merge and retry instead of making a second round trip for it. */
export class MarksConflict extends Error {
  constructor(
    readonly doc: string | null,
    readonly rev: number,
  ) {
    super("marks changed on another device");
    this.name = "MarksConflict";
  }
}

/**
 * This account's marks for one score. `null` covers every "no remote half" case —
 * signed out, offline, server without a library DB, or simply never annotated — because
 * the caller does the same thing in all of them: carry on with the local document.
 */
export async function fetchMarks(scoreId: string): Promise<RemoteMarkDoc | null> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(
      `${apiBaseUrl()}/library/marks/doc?score_id=${encodeURIComponent(scoreId)}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: deadline.signal },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as RemoteMarkDoc | null;
    return body && typeof body.doc === "string" ? body : null;
  } catch {
    return null;
  } finally {
    deadline.cancel();
  }
}

/**
 * Store this account's merged marks for one score.
 *
 * Returns the revision the account now holds, `false` for the soft failures (signed out,
 * offline, no library DB), and THROWS `MarksConflict` for the one failure with a remedy —
 * the caller merges the returned document and pushes again. Distinguishing them matters:
 * retrying a soft failure achieves nothing, while not retrying a conflict loses a
 * device's work. The other throw is `MarksUpgradeRequired`: the server has stopped taking
 * pushes from this build, and the lane must stop sending rather than retry.
 *
 * THE REVISION COMES BACK FROM THE SERVER, and it is not necessarily `rev`. The server
 * moves its stored revision past whatever a write replaced, so two devices can never
 * both hold a number that names the same state; the next push has to be guarded on what
 * is actually stored, which only the server knows.
 *
 * `baseRev` is what the write is GUARDED on: the revision this device last received from
 * the account, or `null` when the account held nothing. `rev` counts this device's own
 * mutations and nothing else — the eraser commits one per pointermove — so it says which
 * document is bigger, never which came after which, and guarding on it let a device full
 * of offline strokes overwrite marks it had never merged. `undefined` sends no guard at
 * all, which is what the server's compatibility path expects; nothing does that on
 * purpose beyond a score this device has never heard back about.
 */
export async function pushMarks(
  scoreId: string,
  doc: string,
  rev: number,
  baseRev?: number | null,
): Promise<number | false> {
  const token = await authToken();
  if (!token) return false;
  const body: Record<string, unknown> = { score_id: scoreId, doc, rev };
  // Present-and-null and absent mean opposite things to the server, so the key is only
  // written when this device actually knows what the account holds.
  if (baseRev !== undefined) body.base_rev = baseRev;
  // The upload ceiling, not the plain one: a season of eraser samples is a document of
  // some size, and this is the one call the store's open of the NEXT score waits on.
  const deadline = requestDeadline(UPLOAD_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}/library/marks/doc`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
  } catch {
    return false; // offline — the device still holds the document; the next open retries
  } finally {
    deadline.cancel();
  }
  noteLibraryPush(res);
  if (res.status === 409) {
    const detail = await res
      .json()
      .then((b: { detail?: { doc?: string | null; rev?: number } }) => b.detail)
      .catch(() => undefined);
    throw new MarksConflict(detail?.doc ?? null, detail?.rev ?? 0);
  }
  if (res.status === 426) {
    const detail = await res
      .json()
      .then((b: { detail?: unknown }) => b.detail)
      .catch(() => undefined);
    throw new MarksUpgradeRequired(typeof detail === "string" && detail ? detail : MARKS_UPGRADE_DETAIL);
  }
  if (!res.ok) return false;
  const stored = await res
    .json()
    .then((b: { rev?: unknown }) => b.rev)
    .catch(() => undefined);
  // A body without a revision is a server from before it sent one; its stored
  // revision is then the one it was handed.
  return typeof stored === "number" ? stored : rev;
}

/** Every annotated score on this account. [] when signed out, offline, or unsupported. */
export async function fetchMarkIndex(): Promise<RemoteMarkIndexRow[]> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return [];
    const res = await fetch(`${apiBaseUrl()}/library/marks`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: deadline.signal,
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as RemoteMarkIndexRow[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  } finally {
    deadline.cancel();
  }
}

/** Drop this account's marks for one score. Best-effort. */
export async function deleteMarks(scoreId: string): Promise<boolean> {
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  try {
    const token = await authToken();
    if (!token) return false;
    const res = await fetch(
      `${apiBaseUrl()}/library/marks/doc?score_id=${encodeURIComponent(scoreId)}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: deadline.signal },
    );
    noteLibraryPush(res);
    return res.ok;
  } catch {
    return false;
  } finally {
    deadline.cancel();
  }
}
