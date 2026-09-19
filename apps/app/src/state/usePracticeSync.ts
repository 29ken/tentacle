/**
 * Two-way sync of the device's practice data with the signed-in account, so
 * everything (history, stored sheets, XP/streaks/badges/quests, and The Deep's
 * ceremony ledger + honors) survives a reinstall or follows the player to a new
 * device.
 *
 * The device stays the source of truth and owns all the logic; the server just
 * holds an opaque snapshot per account (see /community/me/state). On sign-in we
 * PULL the backup and MERGE it with whatever is on the device — nothing on
 * either side is lost — then apply the union locally and PUSH it back. While
 * signed in, any change to history or gamification debounce-pushes a fresh
 * snapshot. Mounted once, in App, alongside useStatsSync.
 *
 * Merge (not last-write-wins) is deliberate: a fresh install merges its empty
 * state with the account and gets everything back, and a device that practiced
 * offline before signing in keeps those runs too.
 */
import { useEffect, useRef } from "react";
import { ApiError, community } from "../api/community.ts";
import { useDeepAwards } from "../skins/deep/awards.ts";
import { useGacha } from "../skins/deep/gacha.ts";
import { useGlimmers } from "../skins/deep/glimmers.ts";
import {
  mergeDeepBackups,
  normalizeDeepBackup,
  type DeepBackup,
} from "../skins/deep/deepBackup.ts";
import { useDeepState } from "../skins/deep/deepState.ts";
import { lookSnapshot, useInkyLook } from "../skins/deep/useInkyLook.ts";
import { boundedFlush, type Flusher, type FlushResult } from "./syncFlush.ts";
import { PRACTICE_CHANNEL, registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import { MAX_AUTH_STRIKES, clearAuthStrikes, noteAuthStrike, useCommunityAuth } from "./useCommunityAuth.ts";
import {
  mergeRuns,
  mergeSheets,
  type PracticeRun,
  type SheetMap,
} from "./history.ts";
import { useHistory } from "./useHistory.ts";
import {
  gamifySnapshot,
  mergePersisted,
  normalizePersisted,
  parkedIds,
  settlePendingAbsorb,
  useGamification,
  type ParkedIds,
  type Persisted,
} from "./useGamification.ts";
import { accountScope } from "./accountScope.ts";

export type { FlushResult } from "./syncFlush.ts";

// v3 added Inky's look to the deep backup. Nothing reads this number — every
// field is normalized defensively — it's here to date a blob when debugging.
// v5 replaced the won set with the Hatchery's append-only draw log.
// v6 gave gamify a quest ledger and run-counter checkpoints (questsBanked,
// questsFrom, runsBase, runsThrough) and made the freeze wallet a fold
// (freezeCarry, freezeCharged, freezeSince, freezeMonths); a v5 reader strips
// them and echoes the totals and the balance, which normalizePersisted knows
// how to read back.
const SNAPSHOT_VERSION = 6;
/** This module's restore channel — anything gated on "the account has landed"
 *  waits for it (see syncStatus). Registered at module load, so a reader that
 *  asks before the first pull even starts still waits. */
const CHANNEL = PRACTICE_CHANNEL;
registerRestoreChannel(CHANNEL);
const PUSH_DEBOUNCE_MS = 2500; // coalesce a burst of changes into one upload
const RESTORE_RETRY_MS = 8000; // re-attempt the pull when the server is unreachable

/** Everything the account backs up for a player. */
export interface PracticeSnapshot {
  runs: PracticeRun[];
  sheets: SheetMap;
  gamify: Persisted;
  /** The Deep's ceremony ledger, honors, and how Inky is dressed. Progress
   *  lives here so a once-ever beat (the hatch, the first encounter) is
   *  once-ever for the PLAYER instead of once per device they sign into; his
   *  look lives here because the Inky they made is theirs, not the device's. */
  deep: DeepBackup;
}

/** The current on-device state, as a snapshot. */
export function localSnapshot(): PracticeSnapshot {
  const h = useHistory.getState();
  const d = useDeepState.getState();
  const a = useDeepAwards.getState();
  const g = useGlimmers.getState();
  const x = useGacha.getState();
  return {
    runs: h.runs,
    sheets: h.sheets,
    gamify: gamifySnapshot(useGamification.getState()),
    deep: {
      ledger: {
        adopted: d.adopted,
        collected: d.collected,
        hatchSeen: d.hatchSeen,
        encounterSeen: d.encounterSeen,
        eggArrived: d.eggArrived,
        grownTo: d.grownTo,
      },
      awards: {
        initialized: a.initialized,
        first90: a.first90,
        pieces: a.pieces,
        scales: a.scales,
        weekCount: a.weekCount,
        lastWeek: a.lastWeek,
        collected: a.collected,
      },
      unlocked: g.unlocked,
      gacha: { draws: x.draws, worn: x.worn, earnedHigh: x.earnedHigh, opened: x.opened, gen: x.gen, path: x.path },
      look: lookSnapshot(),
    },
  };
}

/** Coerce the server's opaque blob into a snapshot, or null if there's nothing
 *  usable saved yet (a brand-new account, or a corrupt row). */
export function normalizeSnapshot(data: unknown): PracticeSnapshot | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  return {
    runs: Array.isArray(d.runs) ? (d.runs as PracticeRun[]) : [],
    sheets:
      d.sheets && typeof d.sheets === "object" && !Array.isArray(d.sheets)
        ? (d.sheets as SheetMap)
        : {},
    gamify: normalizePersisted(d.gamify as Partial<Persisted> | null | undefined),
    // Absent from a v1 blob (written before The Deep synced). An empty backup
    // merges to exactly what the device already has, so an older account's
    // first pull under v2 disturbs nothing — it just starts carrying it.
    deep: normalizeDeepBackup(d.deep),
  };
}

/**
 * Union two snapshots, losing nothing. The restored runs are marked as already
 * counted (lastSync bumped past the newest run) so the gamification engine,
 * which re-runs when history changes, won't re-award XP for loaded-back history
 * — the merged XP is authoritative. The run counters are folded from the merged
 * list itself (see mergePersisted), which is how a run each device recorded
 * since they last met ends up counted on both.
 *
 * `parked` is a claimed anonymous bucket the restore is about to add to the
 * result: its runs and keys are already on the device, indistinguishable from
 * the account's own, so they are left out of the device's side of the merge
 * here and added once afterwards (settlePendingAbsorb) rather than counted on
 * both sides.
 */
export function mergeSnapshots(a: PracticeSnapshot, b: PracticeSnapshot, parked?: ParkedIds): PracticeSnapshot {
  const runs = mergeRuns(a.runs, b.runs);
  const own = parked
    ? {
        runs: a.runs.filter((r) => !parked.runIds.has(r.id)),
        gamify: { ...a.gamify, awarded: a.gamify.awarded.filter((k) => !parked.awardKeys.has(k)) },
      }
    : { runs: a.runs, gamify: a.gamify };
  const gamify = mergePersisted(own.gamify, b.gamify, { a: own.runs, b: b.runs, all: runs });
  const lastSync = runs.reduce((m, r) => (r.date > m ? r.date : m), gamify.lastSync);
  return {
    runs,
    sheets: mergeSheets(a.sheets, b.sheets),
    gamify: { ...gamify, lastSync },
    deep: mergeDeepBackups(a.deep, b.deep),
  };
}

/**
 * What the pull leaves on the device: the account's backup merged with what the
 * device holds (or the device as it stands, for an account with nothing saved
 * yet), with a signed-out bucket claimed before the pull landed ADDED on top.
 *
 * The bucket is parked because it has to be added to the account's numbers, and
 * on a scope the sign-out purged those are not on the device until this moment:
 * added any earlier it sat on the empty local copy, and the merge above threw it
 * away by "the larger wins" (see useGamification.absorbAnonGamify). Adding it
 * here, rather than in a later pass, is what makes it ride the same apply and
 * push as the restore — a parked bucket that never lands is the afternoon's XP
 * and quests silently gone, which is worse than the double-count it replaced.
 */
export function restoredSnapshot(
  local: PracticeSnapshot,
  server: PracticeSnapshot | null,
): PracticeSnapshot {
  const union = server ? mergeSnapshots(local, server, parkedIds() ?? undefined) : local;
  return { ...union, gamify: settlePendingAbsorb(union.gamify, union.runs) };
}

/** A cheap content signature, so we only upload on a real change (sheet bodies
 *  are summarized by length, not hashed — a length change is change enough).
 *  Runs fold in their note: it is the one field that changes *after* a run is
 *  recorded, so the id alone would make an edited note look like no change and
 *  it would never reach the account. */
export function snapshotSignature(s: PracticeSnapshot): string {
  return JSON.stringify({
    r: s.runs.map((x) => (x.note ? `${x.id}\u0000${x.note}` : x.id)),
    s: Object.fromEntries(Object.entries(s.sheets).map(([k, v]) => [k, v.xml.length])),
    g: s.gamify,
    d: s.deep,
  });
}

function toBlob(s: PracticeSnapshot): Record<string, unknown> {
  return { v: SNAPSHOT_VERSION, runs: s.runs, sheets: s.sheets, gamify: s.gamify, deep: s.deep };
}

/** Write a merged snapshot into both stores (gamify first, so the engine sees
 *  the restored lastSync before it reacts to the restored runs). */
function applySnapshot(s: PracticeSnapshot): void {
  useGamification.getState().hydrate(s.gamify);
  useHistory.getState().hydrate(s.runs, s.sheets);
  useDeepState.getState().hydrate(s.deep.ledger);
  useDeepAwards.getState().hydrate(s.deep.awards);
  useGlimmers.getState().hydrate(s.deep.unlocked);
  useGacha.getState().hydrate(s.deep.gacha);
  useInkyLook.getState().hydrate(s.deep.look);
}

/** Push a snapshot with optimistic concurrency. On a 409 — another device wrote
 *  since our last read — re-pull, merge it in, apply, and retry once. Updates the
 *  refs to the version + signature now on the server. */
export async function pushSnapshot(
  token: string,
  snap: PracticeSnapshot,
  versionRef: { current: number },
  lastSig: { current: string | null },
): Promise<void> {
  try {
    const res = await community.putState(token, toBlob(snap), versionRef.current);
    versionRef.current = res.version;
    lastSig.current = snapshotSignature(snap);
  } catch (e) {
    if ((e as { status?: number }).status !== 409) throw e;
    const pulled = await community.getState(token);
    // Still this account's session? The stores are re-pointed the moment a sign-out (or
    // a sign-in as someone else) goes through, and a put that was on the wire when it
    // did resumes HERE, in a process whose history, gamification and Deep state now
    // belong to the anonymous device or to the next account. Merging the pulled
    // backup into those and applying it would write this account's whole practice
    // life into somebody else's buckets — and then upload the union under a token the
    // server has not been told to refuse. Nothing here is worth that: the local copy
    // is either already on the server or held under its own name (see signOut).
    if (useCommunityAuth.getState().token !== token) throw new Error("signed out mid-push");
    const server = normalizeSnapshot(pulled.data);
    // The DEVICE as it is now, not `snap` as it was before the two awaits: a run
    // graded while the put and the re-pull were in flight is not in `snap`, and
    // applySnapshot REPLACES history and gamification — so merging the pre-await
    // copy dropped that run, its XP and its quest progress for good.
    const local = localSnapshot();
    const merged = server ? mergeSnapshots(local, server) : local;
    applySnapshot(merged);
    versionRef.current = pulled.version;
    const res = await community.putState(token, toBlob(merged), versionRef.current);
    versionRef.current = res.version;
    lastSig.current = snapshotSignature(merged);
  }
}


/** Why a push did not land, in the flush's terms. A consent 403 is the one refusal
 *  that is not going to clear itself: every other failure (offline, a 5xx, a token
 *  revoked by a password change) is something the next sign-in as this account
 *  recovers from. */
export function pushFailure(e: unknown): "failed" | "blocked" {
  return e instanceof ApiError && e.status === 403 && e.consentRequired !== null ? "blocked" : "failed";
}

/**
 * The hook's bookkeeping, as plain refs. The transport below is written against these
 * rather than against React state so it can be driven without mounting anything —
 * the sign-out flusher in particular used to run in no test at all, only a stand-in
 * for it, so nothing could notice if its "restored yet?" gate or its purge answer
 * regressed.
 */
export interface SyncRefs {
  /** The token we've finished restoring for; pushing is gated on this so we never
   *  overwrite the account's backup with stale-empty local state before the pull. */
  restoredFor: { current: string | null };
  /** The signature of the last snapshot a push STARTED with (see `inflight`). */
  lastSig: { current: string | null };
  /** The version the server was at when we last read/wrote it, echoed on each write
   *  for optimistic concurrency (0 = never synced this session). */
  version: { current: number };
  /** The push on the wire right now, if any — the restore's seed or a debounced
   *  upload. `lastSig` is set the moment a push starts (so a burst of edits coalesces
   *  into one request), which means "the signature matches" says only that an upload
   *  was BEGUN, not that it landed. The sign-out flush used to read that as "nothing
   *  to do" and let the purge run while the request was still out — a run that then
   *  failed to upload was gone from both ends. It waits on this instead. */
  inflight: { current: Promise<FlushResult> | null };
}

export const newSyncRefs = (): SyncRefs => ({
  restoredFor: { current: null },
  lastSig: { current: null },
  version: { current: 0 },
  inflight: { current: null },
});

/** A push landed: the account's practice is on the server, so the hold, if any, is
 *  over and the next sign-out may purge. */
function landed(): void {
  accountScope.releasePractice(useCommunityAuth.getState().user?.username ?? null);
}

/** Start a push and remember it until it settles. Resolves with what the flush would
 *  report for it; never rejects. */
export function startUpload(token: string, snap: PracticeSnapshot, refs: SyncRefs): Promise<FlushResult> {
  const p: Promise<FlushResult> = pushSnapshot(token, snap, refs.version, refs.lastSig)
    .then((): FlushResult => {
      landed();
      return "synced";
    })
    .catch((e: unknown): FlushResult => {
      refs.lastSig.current = null; // upload failed — retry on the next change
      return pushFailure(e);
    })
    .finally(() => {
      if (refs.inflight.current === p) refs.inflight.current = null;
    });
  refs.inflight.current = p;
  return p;
}

/** How one restore attempt ended. "retry": the server could not be reached, try again
 *  later. "rejected": it could, and it refused the token — this session may be dead.
 *  "stale": the sign-in this was for is over. */
export type RestoreOutcome = "restored" | "retry" | "rejected" | "stale";

/** The longest the pull waits between attempts once it has been failing a while. */
const RESTORE_RETRY_MAX_MS = 2 * 60 * 1000;

/**
 * What to do after a restore attempt that did not land: wait this many ms and try
 * again, "signOut" because the server has now rejected the token often enough, or
 * null because there is nothing to do.
 *
 * Two kinds of failure, treated differently on purpose. An unreachable server is
 * retried with a doubling wait (the fixed eight seconds meant a phone left open on
 * a dead network polled forever at that rate). A 401 is not a network blip: the
 * server answered, and said the token is dead — a password changed on the other
 * device, a session past its TTL — and retrying it every eight seconds for as long
 * as the app was open was a few hundred rejected requests an hour that never
 * restored or pushed anything, with the app still saying "signed in". It used to
 * be retired only when the Community tab mounted and counted its own strikes. The
 * same strike counter is used here (a lone 401 must still not sign anyone out —
 * see MAX_AUTH_STRIKES), and the same sign-out follows once it is reached.
 */
export function nextRestoreStep(
  outcome: RestoreOutcome,
  attempt: number,
  strikes: () => number = noteAuthStrike,
): number | "signOut" | null {
  if (outcome === "retry") return Math.min(RESTORE_RETRY_MS * 2 ** attempt, RESTORE_RETRY_MAX_MS);
  if (outcome === "rejected") return strikes() >= MAX_AUTH_STRIKES ? "signOut" : RESTORE_RETRY_MS;
  return null;
}

/**
 * One attempt at the restore: pull the account's backup, merge it with the device,
 * apply the union, and seed the server with it. Pushes for this token may flow only
 * once this has returned "restored".
 */
export async function restoreOnce(
  token: string,
  refs: SyncRefs,
  isCancelled: () => boolean,
): Promise<RestoreOutcome> {
  let res: { data: unknown; version: number };
  try {
    res = await community.getState(token);
  } catch (e) {
    return e instanceof ApiError && e.status === 401 ? "rejected" : "retry";
  }
  // The server took the token, so the strikes are over — they count CONSECUTIVE
  // rejections, and a pull that lands is what ends a run of them. Left standing, one
  // transient 401 (a cold start, a replica without the session yet) followed by weeks
  // of good pulls would still be one strike from signing the player out.
  clearAuthStrikes();
  if (isCancelled() || useCommunityAuth.getState().token !== token) return "stale";
  // Read the device AFTER the pull. There is no request timeout on getState, so
  // on school Wi-Fi this can be many seconds — long enough to finish a run — and
  // applySnapshot replaces history and gamification wholesale, so a snapshot
  // taken before the await silently threw that run and its XP away.
  const merged = restoredSnapshot(localSnapshot(), normalizeSnapshot(res.data));
  applySnapshot(merged);
  refs.version.current = res.version;
  refs.lastSig.current = snapshotSignature(merged);
  refs.restoredFor.current = token; // pushes may flow now
  // …and anything waiting on the account's whole story can act (see
  // syncStatus): The Deep's adoption reads the stats exactly once.
  useSyncStatus.getState().markRestored(CHANNEL, token);
  await startUpload(token, merged, refs); // seeding; a failure clears lastSig so the next change retries
  return "restored";
}

/**
 * The sign-out's flush: the same push, now, outside the debounce. Only after the
 * restore for this token — before it, the device may be BEHIND the server and a
 * push would overwrite the account's backup with stale-empty local state, which
 * is the one thing this hook exists to prevent; "failed" then keeps the local
 * copy, which is the right answer for an unknown. `cancelDebounce` drops a push
 * that is scheduled but not yet started: this one supersedes it.
 */
export function makeFlusher(token: string, refs: SyncRefs, cancelDebounce: () => void): Flusher {
  return async () => {
    if (refs.restoredFor.current !== token) return "failed";
    cancelDebounce();
    // A push already out: its outcome is the answer for everything it carried. Only
    // once it lands does the signature it set mean "the server has this" — and if
    // the device changed again meanwhile, the comparison below catches that.
    const pending = refs.inflight.current;
    if (pending) {
      const outcome = await pending;
      if (outcome !== "synced") return outcome;
    }
    const snap = localSnapshot();
    const sig = snapshotSignature(snap);
    if (sig === refs.lastSig.current) return "nothing";
    refs.lastSig.current = sig;
    return startUpload(token, snap, refs);
  };
}

/** Registered by the mounted hook, which owns the refs. */
let flusher: Flusher | null = null;

/** Test seam. */
export function _setFlusherForTests(f: Flusher | null): void {
  flusher = f;
}

/** Upload whatever the server has not received, now, and say whether it landed
 *  (see state/syncFlush for the contract and the deadline). */
export const flushPracticeSync = (timeoutMs = 5000): Promise<FlushResult> => boundedFlush(flusher, timeoutMs);

export function usePracticeSync(): void {
  const token = useCommunityAuth((s) => s.token);
  const refs = useRef(newSyncRefs()).current;

  // Restore: pull + merge + push, once per signed-in token (retrying the pull
  // while the server is unreachable rather than enabling pushes prematurely).
  useEffect(() => {
    if (!token) {
      refs.restoredFor.current = null;
      refs.lastSig.current = null;
      useSyncStatus.getState().markRestored(CHANNEL, null);
      return;
    }
    if (refs.restoredFor.current === token) return;
    let cancelled = false;
    let retry: number | undefined;
    let attempts = 0;
    const attempt = async (): Promise<void> => {
      const outcome = await restoreOnce(token, refs, () => cancelled);
      if (cancelled) return;
      const next = nextRestoreStep(outcome, attempts++);
      if (next === "signOut") void useCommunityAuth.getState().signOut();
      else if (next !== null) retry = window.setTimeout(() => void attempt(), next);
    };
    void attempt();
    return () => {
      cancelled = true;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [token, refs]);

  // Push: any history/gamification change uploads a fresh snapshot (debounced,
  // de-duplicated by signature), but only after the restore for this token.
  useEffect(() => {
    if (!token) return;
    let timer: number | undefined;
    const cancelDebounce = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const schedule = () => {
      if (refs.restoredFor.current !== token) return;
      cancelDebounce();
      timer = window.setTimeout(() => {
        const snap = localSnapshot();
        const sig = snapshotSignature(snap);
        if (sig === refs.lastSig.current) return;
        refs.lastSig.current = sig;
        void startUpload(token, snap, refs);
      }, PUSH_DEBOUNCE_MS);
    };
    flusher = makeFlusher(token, refs, cancelDebounce);
    const unsubHistory = useHistory.subscribe(schedule);
    const unsubGamify = useGamification.subscribe(schedule);
    // A retrieval played or an honor observed is progress the other device must
    // not replay, so the ledger and the hoard push like everything else.
    const unsubDeep = useDeepState.subscribe(schedule);
    const unsubAwards = useDeepAwards.subscribe(schedule);
    const unsubWallet = useGlimmers.subscribe(schedule);
    // A part drawn from the Hatchery is both a holding and a star spent, so it
    // uploads like the wallet does.
    const unsubDrawn = useGacha.subscribe(schedule);
    // Dressing him is a change the player made and expects to find waiting on
    // their other device, so it uploads like anything else.
    const unsubLook = useInkyLook.subscribe(schedule);
    return () => {
      flusher = null;
      cancelDebounce();
      unsubHistory();
      unsubGamify();
      unsubDeep();
      unsubAwards();
      unsubWallet();
      unsubDrawn();
      unsubLook();
    };
  }, [token, refs]);
}
