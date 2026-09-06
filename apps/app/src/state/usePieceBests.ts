/**
 * The archive's per-piece bests, for the screens that show a personal best.
 *
 * state/useHistory is a DISPLAY CACHE capped at MAX_RUNS, so anything counted
 * over a piece's whole life — best score, take count, fastest tempo cleared —
 * silently reset once a player passed 200 runs: the run holding the record had
 * been trimmed out. The record itself is in state/runArchive (uncapped,
 * IndexedDB), but scanning it on every render would pull every archived run's
 * per-note detail into memory, which is exactly what the caps exist to avoid.
 * So the archive keeps a few numbers per piece and this reads those.
 *
 * Component state, not a store, for the same reason HistoryPanel pages the
 * archive that way: the reads are async and the result is small and derived —
 * nothing else has to be told about it.
 *
 * The map is only ever a FLOOR (history.groupByPiece maxes the cache against
 * it) or a veto (the tempo quest). That is what makes the read cheap to get
 * slightly late: the archive write for a just-recorded run may still be in
 * flight when this refreshes, and the run is in the display cache either way.
 * An unavailable archive (private mode, older WebView, tests) yields `{}` and
 * every caller falls back to the cache, exactly as before.
 */
import { useEffect, useState } from "react";

import type { PieceBestsMap } from "./history.ts";
import { listPieceBests } from "./runArchive.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useHistory } from "./useHistory.ts";

/** The active account's per-piece bests, re-read when the history changes. */
export function usePieceBests(): PieceBestsMap {
  // Recording, deleting, refining and the sync merge all land in `runs`, and
  // all of them can move a best — so it is the one trigger needed. `owner` is
  // the second: the rows are keyed per account, and a sign-in/out changes whose
  // they are without changing the run list first.
  const runs = useHistory((s) => s.runs);
  const owner = useCommunityAuth((s) => s.user?.username ?? "");
  const [bests, setBests] = useState<PieceBestsMap>({});

  useEffect(() => {
    let live = true;
    void listPieceBests().then((map) => {
      // Keep the previous object when nothing actually moved. Most history
      // changes (a note, a re-render after a sync) leave every best where it
      // was, and a fresh identity here would re-run the gamification engine and
      // re-publish the iOS widget snapshot for nothing — and would do it on
      // every render on a device with no archive at all, where the answer is
      // always the same empty map.
      if (live) setBests((prev) => (JSON.stringify(prev) === JSON.stringify(map) ? prev : map));
    });
    return () => {
      live = false;
    };
  }, [runs, owner]);

  return bests;
}
