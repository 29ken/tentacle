import { useCallback, useEffect, useState } from "react";
import type { LibraryScore } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { listImports } from "../api/imports.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDownloads } from "../state/useDownloads.ts";
import { useImports } from "../state/useImports.ts";
import { mergeLibraryDocs, type LibraryDoc } from "./libraryDocs.ts";

export type { LibraryDoc, LibraryDocKind } from "./libraryDocs.ts";

/**
 * Gather the four stores that each hold a slice of "my saved music" into one deduped
 * document list for the library home:
 *   - local PDF scans        (useImports)      → opened in the PDF reader
 *   - server MusicXML imports (listImports)    → their own uploaded notation
 *   - saved repertoire        (community API)  → corpus pieces they starred
 *   - offline downloads       (useDownloads)   → corpus pieces pinned for offline
 *
 * Scans and downloads are reactive (zustand); imports and repertoire are fetched from
 * the server and refreshed on demand. Signed out, only the local slices appear — the
 * server-backed ones need an account and quietly stay empty. The dedup/priority rules
 * live in the pure mergeLibraryDocs (see libraryDocs.ts).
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
  const token = useCommunityAuth((s) => s.token);
  const user = useCommunityAuth((s) => s.user);
  const username = user?.username ?? null;

  const [imports, setImports] = useState<LibraryScore[]>([]);
  const [repertoire, setRepertoire] = useState<RepertoireItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    // No account → no server-backed music. Clear anything a previous session left.
    if (!token || !username) {
      setImports([]);
      setRepertoire([]);
      return;
    }
    let live = true;
    setLoading(true);
    void Promise.allSettled([listImports(), community.repertoire(username)])
      .then(([imp, rep]) => {
        if (!live) return;
        if (imp.status === "fulfilled") setImports(imp.value);
        if (rep.status === "fulfilled") setRepertoire(rep.value.repertoire);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [token, username, nonce]);

  const docs = mergeLibraryDocs({ scans, imports, repertoire, downloads });
  return { docs, loading, refresh };
}
