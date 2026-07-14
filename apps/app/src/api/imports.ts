/**
 * User-imported scores (`/library/import`, `/library/imports`).
 *
 * The Library was read-only: you could open a file to play along with it, but the
 * MusicXML lived only on that device — it couldn't be saved to your repertoire,
 * attached to a class assignment, or reopened anywhere else. Importing stores it
 * server-side as an ordinary library score (`source: "user"`), so everything that
 * already works on a LibraryScore works on it.
 */

import { apiBaseUrl, type LibraryScore } from "./client.ts";
import { getToken } from "../state/secureToken.ts";

/** Upload a MusicXML/.mxl file and get back a real LibraryScore. Signed-in only —
 *  an import belongs to someone. */
export async function importScore(
  file: File,
  meta?: { title?: string; composer?: string; instrument?: string },
): Promise<LibraryScore> {
  const token = await getToken();
  if (!token) throw new Error("Sign in to import a score.");

  const form = new FormData();
  form.append("score", file);
  if (meta?.title) form.append("title", meta.title);
  if (meta?.composer) form.append("composer", meta.composer);
  if (meta?.instrument) form.append("instrument", meta.instrument);

  const res = await fetch(`${apiBaseUrl()}/library/import`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    // The server's messages here are written to be shown ("that doesn't look like
    // MusicXML", "delete one first"), so surface them rather than a generic error.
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
  try {
    const token = await getToken();
    if (!token) return [];
    const res = await fetch(`${apiBaseUrl()}/library/imports`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    return (await res.json()) as LibraryScore[];
  } catch {
    return [];
  }
}

export async function deleteImport(extId: string): Promise<boolean> {
  const token = await getToken();
  if (!token) return false;
  const res = await fetch(`${apiBaseUrl()}/library/imports/${encodeURIComponent(extId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok;
}
