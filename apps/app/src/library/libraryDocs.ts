import type { LibraryScore } from "../api/client.ts";
import type { RepertoireItem } from "../api/community.ts";
import type { DownloadedPiece } from "../state/useDownloads.ts";
import type { SavedImport } from "../state/useImports.ts";
import { sheetToScore, type SavedSheet } from "./generatedSheets.ts";
import type { FundamentalsSheet } from "../scales/sheet.ts";
import type { ShelfPiece } from "./shelf/shelfDoc.ts";

/**
 * Pure model for the unified library document list (no React, no stores) so the
 * merge/dedup rules can be unit-tested. The hook that gathers the live data lives in
 * useLibraryDocs.ts.
 */
export type LibraryDocKind = "pdf" | "score";

export interface LibraryDoc {
  /** Stable identity: dedup key, folder-membership join key, and React key. */
  key: string;
  title: string;
  composer?: string | null;
  /** pdf = a scan (PDF reader); score = MusicXML (LibraryDetail). */
  kind: LibraryDocKind;
  /** For sorting newest-first; 0 when the source carries no timestamp. */
  addedAt: number;
  origin: "scan" | "import" | "repertoire" | "download" | "generated" | "shelf";
  /** kind === "pdf": the scan to open in the reader. */
  scan?: SavedImport;
  /** kind === "score": a LibraryScore good enough for LibraryDetail to render/play. */
  score?: LibraryScore;
  /** origin === "repertoire": the row id, so the piece can be un-saved from the detail. */
  repertoireId?: number;
  /** Pinned for offline use — drives an "Offline" badge. */
  offline?: boolean;
  /**
   * origin === "generated": the spec this document was built from. Carried on the doc
   * because a generated sheet has no server behind it — the reader needs the spec to
   * sound a local timeline, and Play along needs it to hand the sheet to the scales
   * screen. See library/generatedSheets.ts.
   */
  sheet?: FundamentalsSheet;
  /**
   * The account knows this piece but THIS device does not hold its file — a PDF imported
   * on the player's other phone. The tile is real (it has a title, a folder, a place in
   * the order) and it is deliberately not hidden: a library that showed the folders
   * someone built but silently dropped what was in them would read as data loss. It just
   * cannot be opened here until the same file arrives.
   *
   * Only ever set on a `shelf` document, and never on one whose bytes are reachable — a
   * synced piece that IS openable (a pinned catalogue score, with a server URL) is an
   * ordinary document.
   */
  elsewhere?: boolean;
}

/** The stable identity of a MusicXML-backed piece, shared across the stores that can
 *  each hold it (import / repertoire / download) so it lists once. */
export const pieceKey = (source: string, extId: string): string => `piece:${source}:${extId}`;

/** Minimal LibraryScore from a saved repertoire row — enough for LibraryDetail to open
 *  it from its pinned/served MusicXML. Mirrors LibrarySearch.downloadedToScore. */
export function repertoireToScore(r: RepertoireItem): LibraryScore {
  return {
    // Repertoire carries no library uid; a source:ext identity is stable enough for the
    // detail view's download/offline bookkeeping.
    uid: `${r.source}:${r.ext_id}`,
    source: r.source,
    ext_id: r.ext_id,
    title: r.title,
    composer: r.composer,
    instrument: r.instrument,
    musicxml_url: r.musicxml_url,
    kind: (r.kind as LibraryScore["kind"]) ?? "musicxml",
  };
}

export function downloadedToScore(d: DownloadedPiece): LibraryScore {
  return {
    uid: d.uid,
    source: d.source,
    ext_id: d.ext_id,
    title: d.title,
    composer: d.composer,
    instrument: d.instrument,
    musicxml_url: d.musicxml_url,
    kind: "musicxml",
  };
}

/**
 * Pure merge — deduped, newest first. Priority for a shared identity: repertoire
 * (removable, dated) > import > download; a lower-priority source that arrives after
 * only marks the existing doc as offline. Scans are always their own identity.
 *
 * `titles` are the names the player gave pieces themselves (see state/useDocTitles): a
 * docKey -> name map laid over the merged list. The override travels with the embedded
 * LibraryScore too, so a renamed piece reads the same name in the detail hub and
 * everywhere the doc is opened — the source rows are never touched.
 */
export function mergeLibraryDocs(input: {
  scans: SavedImport[];
  imports: LibraryScore[];
  repertoire: RepertoireItem[];
  downloads: DownloadedPiece[];
  /** Fundamentals sheets the player generated — local-only, so never deduped against
   *  the server-backed sources above (their identity is their own content hash). */
  generated?: SavedSheet[];
  /** Pieces the ACCOUNT knows are on this shelf. Lowest priority of all: a device that
   *  holds the real file always wins, so these only ever fill the gaps. */
  shelf?: ShelfPiece[];
  titles?: Record<string, string>;
}): LibraryDoc[] {
  const byKey = new Map<string, LibraryDoc>();

  for (const s of input.imports) {
    const key = pieceKey(s.source, s.ext_id);
    byKey.set(key, {
      key,
      title: s.title,
      composer: s.composer,
      kind: "score",
      addedAt: 0,
      origin: "import",
      score: s,
    });
  }

  for (const r of input.repertoire) {
    const key = pieceKey(r.source, r.ext_id);
    byKey.set(key, {
      key,
      title: r.title,
      composer: r.composer,
      kind: "score",
      addedAt: Date.parse(r.created_at) || 0,
      origin: "repertoire",
      score: repertoireToScore(r),
      repertoireId: r.id,
    });
  }

  for (const d of input.downloads) {
    const key = pieceKey(d.source, d.ext_id);
    const existing = byKey.get(key);
    if (existing) {
      existing.offline = true; // already listed (starred/imported) — just flag it
      continue;
    }
    byKey.set(key, {
      key,
      title: d.title,
      composer: d.composer,
      kind: "score",
      addedAt: 0,
      origin: "download",
      score: downloadedToScore(d),
      offline: true,
    });
  }

  const scans: LibraryDoc[] = input.scans.map((s) => ({
    key: `scan:${s.id}`,
    title: s.title,
    composer: s.composer,
    kind: "pdf",
    addedAt: s.addedAt,
    origin: "scan",
    scan: s,
  }));

  const generated: LibraryDoc[] = (input.generated ?? []).map((g) => ({
    key: `sheet:${g.id}`,
    title: g.sheet.title,
    composer: null,
    kind: "score",
    addedAt: g.addedAt,
    origin: "generated",
    score: sheetToScore(g),
    sheet: g.sheet,
  }));

  // Everything this device can actually open, in the priority the sources above set.
  const held = [...scans, ...generated, ...byKey.values()];
  const here = new Set(held.map((d) => d.key));
  // …then whatever the account says is on the shelf that this device has no copy of. A
  // catalogue piece comes with a server URL and opens normally; a scan's bytes are on the
  // device that imported them, so it is marked and waits to be reunited with its file.
  const elsewhere: LibraryDoc[] = (input.shelf ?? [])
    .filter((p) => !here.has(p.key))
    .map((p) => ({
      key: p.key,
      title: p.title,
      composer: p.composer,
      kind: p.kind,
      addedAt: p.addedAt,
      origin: "shelf" as const,
      ...(p.score ? { score: p.score } : {}),
      ...(p.scan ? { scan: p.scan, elsewhere: true } : {}),
    }));

  return [...held, ...elsewhere]
    .map((doc) => named(doc, input.titles?.[doc.key]))
    .sort((a, b) => b.addedAt - a.addedAt);
}

/** A document under the name the player gave it, or unchanged when they gave it none.
 *  The embedded score/scan is copied, never mutated — those objects belong to the stores
 *  (and to the cached server response) the merge was handed. */
function named(doc: LibraryDoc, custom: string | undefined): LibraryDoc {
  const title = custom?.trim();
  if (!title || title === doc.title) return doc;
  const out: LibraryDoc = { ...doc, title };
  if (doc.score) out.score = { ...doc.score, title };
  if (doc.scan) out.scan = { ...doc.scan, title };
  return out;
}
