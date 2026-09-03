/**
 * How a piece from your history gets reopened — the Repertoire layout's one
 * piece of plumbing.
 *
 * A history group remembers what you played, not how to play it again: an
 * uploaded piece keeps its MusicXML in the bounded sheet store, a library piece
 * keeps a URL, a scale run keeps neither because the scales screen builds its
 * own. So "tap the piece to play it again" needs this resolution step, and it
 * can genuinely fail — a sheet evicted from the store is gone, and the honest
 * answer then is to send you to the library rather than to a blank player.
 *
 * Pure and separate from the layout so the failure cases are testable; the
 * caller (App) owns the actual navigation. Home and The Deep's home each grew
 * their own private copy of this logic — this one lives on its own so the
 * studio didn't add a third.
 */
import type { PieceGroup, SheetMap } from "../state/history.ts";
import type { LibraryScore } from "../api/client.ts";

export type Resume =
  /** A library piece that can be rebuilt from its stored sheet URL. */
  | { kind: "score"; score: LibraryScore }
  /** A scale run — the scales screen owns its own material. */
  | { kind: "scales" }
  /** An own upload whose MusicXML is still in the sheet store. */
  | { kind: "xml"; xml: string; title: string }
  /** Nothing resumable survived — go and find something instead. */
  | { kind: "browse" };

/** Rebuild the minimal LibraryScore a play session needs from a history group.
 *  Null for own uploads, built-ins and scales — none has a resumable library id. */
function libraryScore(group: PieceGroup): LibraryScore | null {
  const idx = group.key.indexOf(":");
  if (idx < 0) return null;
  const source = group.key.slice(0, idx);
  const ext_id = group.key.slice(idx + 1);
  if (source === "own" || source === "builtin" || source === "scale") return null;
  const withSheet = group.runs.find((r) => r.detail?.sheetUrl);
  if (!withSheet?.detail?.sheetUrl) return null;
  return {
    uid: group.key,
    source,
    ext_id,
    title: group.title,
    musicxml_url: withSheet.detail.sheetUrl,
    kind: "musicxml",
  };
}

/** MusicXML still held client-side for this piece, newest run first. */
function storedXml(group: PieceGroup, sheets: SheetMap): string | null {
  for (const r of group.runs) {
    const k = r.detail?.sheetKey;
    const xml = k ? sheets[k]?.xml : undefined;
    if (xml) return xml;
  }
  return null;
}

/** What tapping this piece should do. Order matters: a library score is the
 *  richest way back in, and scales are decided by the key rather than by what
 *  happens to be in the sheet store. */
export function resolveResume(group: PieceGroup, sheets: SheetMap): Resume {
  const score = libraryScore(group);
  if (score) return { kind: "score", score };
  if (group.key.startsWith("scale:")) return { kind: "scales" };
  const xml = storedXml(group, sheets);
  if (xml) return { kind: "xml", xml, title: group.title };
  return { kind: "browse" };
}
