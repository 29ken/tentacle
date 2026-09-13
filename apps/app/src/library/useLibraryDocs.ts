import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryScore } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { listImports } from "../api/imports.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDocTitles } from "../state/useDocTitles.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useImports } from "../state/useImports.ts";
import { loadCachedServerDocs, saveCachedServerDocs } from "./libraryCache.ts";
import { useGeneratedSheets } from "./generatedSheets.ts";
import { mergeLibraryDocs, type LibraryDoc } from "./libraryDocs.ts";
import type { ShelfPiece } from "./shelf/shelfDoc.ts";
import { pieceManifest } from "./shelf/shelfPieces.ts";
import { shelfSettled } from "./shelf/shelfSync.ts";

export type { LibraryDoc, LibraryDocKind } from "./libraryDocs.ts";

/**
 * Gather the four stores that each hold a slice of "my saved music" into one deduped
 * document list for the library home:
 *   - local PDF scans        (useImports)      → opened in the PDF reader
 *   - server MusicXML imports (listImports)    → their own uploaded notation
 *   - saved repertoire        (community API)  → corpus pieces they starred
 *   - offline downloads       (useDownloads)   → corpus pieces pinned for offline
 *   - generated sheets        (useGeneratedSheets) → fundamentals the player built
 *
 * Scans and downloads are reactive (zustand); imports and repertoire are fetched from
 * the server and refreshed on demand. Signed out, only the local slices appear — the
 * server-backed ones need an account and quietly stay empty. The dedup/priority rules
 * live in the pure mergeLibraryDocs (see libraryDocs.ts).
 *
 * The scan/download slices hydrate synchronously from localStorage, so they are in the
 * list on the first paint; the server slices would otherwise stay empty until their
 * ~2s fetch resolves, so "score" tiles popped in seconds after the scans beside them.
 * To match, the server slices are SEEDED from a localStorage snapshot (libraryCache) in
 * the state initializer and then revalidated by the live fetch — stale-while-revalidate.
 */
export interface UseLibraryDocs {
  docs: LibraryDoc[];
  /** True while the first server fetch (imports + repertoire) is in flight. */
  loading: boolean;
  /** Re-fetch the server-backed slices (after an add, delete, or un-save). */
  refresh: () => void;
}

export function useLibraryDocs(): UseLibraryDocs {
  const scans = useImports((s) => s.list);
  const downloads = useDownloads((s) => s.list);
  const generated = useGeneratedSheets((s) => s.list);
  // Plant the sample sheet the first time a library is ever opened, so the built-in
  // Fundamentals folder is not an empty room. Once ever — see `seedSample`.
  //
  // AFTER the account has spoken, though. "Once ever" is once for the PLAYER, and the
  // flag saying it already happened lives in their shelf; planting before the first sync
  // settles would put the sample back on every new device they sign into, including the
  // one they deleted it from years ago. Everything else here renders from local state
  // immediately — this is the only thing worth waiting on.
  useEffect(() => {
    void shelfSettled().then(() => useGeneratedSheets.getState().seedSample());
  }, []);

  // Pieces the account knows are on this shelf but this device may not hold — imported
  // scans and offline pins from the player's other devices. Not a zustand store (see
  // shelf/shelfPieces.ts for why it can't be), so it is re-read on its own event.
  const [shelf, setShelf] = useState<ShelfPiece[]>(() => Object.values(pieceManifest().pieces));
  useEffect(() => {
    const reread = (): void => setShelf(Object.values(pieceManifest().pieces));
    window.addEventListener("tentacle:shelf-piece", reread);
    // A sync that lands while the library is open replaces the manifest wholesale, and
    // that arrives on the same event — so one listener covers both.
    return () => window.removeEventListener("tentacle:shelf-piece", reread);
  }, []);
  // The names the player gave pieces themselves — laid over the merged list, so a rename
  // shows the moment it's typed without any of the four sources being rewritten.
  const titles = useDocTitles((s) => s.titles);
  const token = useCommunityAuth((s) => s.token);
  const user = useCommunityAuth((s) => s.user);
  const username = user?.username ?? null;

  // Seed both server slices from the last-known cache so score tiles paint on the FIRST
  // render (see header). The initializer runs once per mount — and the shell remounts
  // each tab on switch, so every Library open re-reads it and is instant. Signed out →
  // empty (no per-user cache to read).
  const [imports, setImports] = useState<LibraryScore[]>(
    () => (token && username ? loadCachedServerDocs(username)?.imports ?? [] : []),
  );
  const [repertoire, setRepertoire] = useState<RepertoireItem[]>(
    () => (token && username ? loadCachedServerDocs(username)?.repertoire ?? [] : []),
  );
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);

  // The user whose cache is currently reflected in state. An account switch after mount
  // re-seeds from the new user's cache; a plain refresh() must NOT flash back to it.
  const hydratedFrom = useRef<string | null>(token && username ? username : null);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    // No account → no server-backed music. Clear anything a previous session left.
    if (!token || !username) {
      setImports([]);
      setRepertoire([]);
      hydratedFrom.current = null;
      return;
    }
    // Signed in as a different user than the seed reflects (account switch) → show that
    // user's cached docs immediately, before the network catches up.
    if (hydratedFrom.current !== username) {
      const cached = loadCachedServerDocs(username);
      setImports(cached?.imports ?? []);
      setRepertoire(cached?.repertoire ?? []);
      hydratedFrom.current = username;
    }
    let live = true;
    setLoading(true);
    void Promise.allSettled([listImports(), community.repertoire(username, token)])
      .then(([imp, rep]) => {
        if (!live) return;
        const nextImports = imp.status === "fulfilled" ? imp.value : null;
        const nextRepertoire = rep.status === "fulfilled" ? rep.value.repertoire : null;
        if (nextImports) setImports(nextImports);
        if (nextRepertoire) setRepertoire(nextRepertoire);
        // Persist whatever fresh data arrived so the next open paints instantly. A slice
        // whose fetch failed keeps its previously-cached value, so one failed request
        // doesn't wipe the good half of the cache.
        if (nextImports || nextRepertoire) {
          const base = loadCachedServerDocs(username);
          saveCachedServerDocs(username, {
            imports: nextImports ?? base?.imports ?? [],
            repertoire: nextRepertoire ?? base?.repertoire ?? [],
          });
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [token, username, nonce]);

  const docs = mergeLibraryDocs({ scans, imports, repertoire, downloads, generated, shelf, titles });
  return { docs, loading, refresh };
}
