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
 * once from the parked rows so the bytes, the plan, the marks and the takes agree. The
 * BYTES are the only thing kept by hash alone: the pinned file is one file whoever waits
 * for it, so the union of every account's parked scans is the set to spare. Everything
 * else is kept PER OWNER — the marks because they are addressed to an owner already
 * (annot/markScope.ts), the take list and the plan because parking moves them under the
 * owner for exactly this reason (library/scanHold.ts). A content hash is a hash of the
 * file, shared by everyone who imports it, and a take list spared under the bare hash
 * was one student's practice audio in the next student's panel.
 *
 * Nothing waits for the anonymous device: parking runs signed in, so `keeps(null, …)` is
 * always false. When the account signs back in the rows return to the list, the sweep
 * sends them, and the next sign-out finds them on the account and parks nothing — at
 * which point everything here is purgeable again, as it should be.
 */
import { allParkedScanIds, parkedScanIdsByOwner, parkedScans } from "../state/useImports.ts";

export interface KeptScans {
  /** Every kept scan on this device, whoever waits for it — for the pinned bytes, the
   *  one store that is a single copy per hash. */
  readonly ids: ReadonlySet<string>;
  /** The kept scans of each account, by name — for the stores held per owner (the
   *  marks, and the take list and plan scanHold moves), and for the audio prune, which
   *  reads its take ids out of each owner's held lists. */
  readonly byOwner: ReadonlyMap<string, ReadonlySet<string>>;
  /** Whether `owner` set `scanId` aside. */
  keeps(owner: string | null, scanId: string): boolean;
}

const NONE: ReadonlySet<string> = new Set();

/** Build the answer from the parked rows as they stand right now. Reads storage once,
 *  never per key, because the purge asks about every key it holds. */
export function keptScans(): KeptScans {
  const byOwner = parkedScanIdsByOwner();
  return {
    ids: allParkedScanIds(),
    byOwner,
    keeps: (owner, scanId) => owner !== null && (byOwner.get(owner) ?? NONE).has(scanId),
  };
}

/** The scans `owner` set aside — the per-account slice, for a purge that runs per owner
 *  (accountScope's clearAccount hook in annot/markDoc). */
export function keptScanIdsFor(owner: string | null): ReadonlySet<string> {
  if (owner === null) return NONE;
  return new Set(parkedScans(owner).map((s) => s.id));
}
