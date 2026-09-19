/**
 * The scans a sign-out keeps on this device, and for whom.
 *
 * A scan the account never took — imported inside the sweep's debounce, over the
 * auto-upload size, or refused until a parent consents — is on this device alone, and
 * the sign-out purge used to be the thing that destroyed the only copy. The imports store
 * now sets those rows aside under the account's own name (state/useImports `park`, the
 * durable record: it survives the purge under the library hold and is invisible to every
 * other account), and the purge spares their PDF bytes. But a scan is not just its bytes.
 * The page arrangement, the markings and the practice takes hang off the same content
 * hash, and a scan that came back with none of them came back as a stranger's copy: the
 * pages in their original order, every fingering gone, the takes unplayable.
 *
 * So this is the one answer every purge reads — "is this scan kept, and by whom?" — built
 * once from the parked rows so the bytes, the plan, the marks and the takes agree. Two
 * shapes, because the stores are keyed two ways: the plan and the takes by content hash
 * alone (a device-global key, so the union of every account's parked scans is the set to
 * spare), the marks by owner AND score (markScope.ts), so a mark is spared only for the
 * account that set the scan aside. Another account's marks on the same hash were already
 * purged at that account's own sign-out, or are its own unsynced ones, which markPending
 * protects by itself.
 *
 * Nothing waits for the anonymous device: parking runs signed in, so `keeps(null, …)` is
 * always false. When the account signs back in the rows return to the list, the sweep
 * sends them, and the next sign-out finds them on the account and parks nothing — at
 * which point everything here is purgeable again, as it should be.
 */
import { allParkedScanIds, parkedScans } from "../state/useImports.ts";

export interface KeptScans {
  /** Every kept scan on this device, whoever waits for it — for the stores keyed by the
   *  content hash alone (the page plan, the take list, the pinned bytes). */
  readonly ids: ReadonlySet<string>;
  /** Whether `owner` set `scanId` aside — for the stores keyed by owner too (marks). */
  keeps(owner: string | null, scanId: string): boolean;
}

const NONE: ReadonlySet<string> = new Set();

/** Build the answer from the parked rows as they stand right now. Reads storage once per
 *  owner asked about, never per key, because the purge asks about every key it holds. */
export function keptScans(): KeptScans {
  const byOwner = new Map<string, ReadonlySet<string>>();
  const forOwner = (owner: string | null): ReadonlySet<string> => {
    if (owner === null) return NONE;
    let ids = byOwner.get(owner);
    if (!ids) {
      ids = new Set(parkedScans(owner).map((s) => s.id));
      byOwner.set(owner, ids);
    }
    return ids;
  };
  return {
    ids: allParkedScanIds(),
    keeps: (owner, scanId) => forOwner(owner).has(scanId),
  };
}

/** The scans `owner` set aside — the per-account slice, for a purge that runs per owner
 *  (accountScope's clearAccount hook in annot/markDoc). */
export function keptScanIdsFor(owner: string | null): ReadonlySet<string> {
  if (owner === null) return NONE;
  return new Set(parkedScans(owner).map((s) => s.id));
}
