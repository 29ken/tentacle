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
import { community } from "../api/community.ts";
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
import { registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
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
  useGamification,
  type Persisted,
} from "./useGamification.ts";
import { accountScope } from "./accountScope.ts";

// v3 added Inky's look to the deep backup. Nothing reads this number — every
// field is normalized defensively — it's here to date a blob when debugging.
// v5 replaced the won set with the Hatchery's append-only draw log.
const SNAPSHOT_VERSION = 5;
/** This module's restore channel — anything gated on "the account has landed"
 *  waits for it (see syncStatus). Registered at module load, so a reader that
 *  asks before the first pull even starts still waits. */
const CHANNEL = "practice";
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
function localSnapshot(): PracticeSnapshot {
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

/** Union two snapshots, losing nothing. The restored runs are marked as already
 *  counted (lastSync bumped past the newest run) so the gamification engine,
 *  which re-runs when history changes, won't re-award XP for loaded-back history
 *  — the merged totals are authoritative. */
export function mergeSnapshots(a: PracticeSnapshot, b: PracticeSnapshot): PracticeSnapshot {
  const runs = mergeRuns(a.runs, b.runs);
  const gamify = mergePersisted(a.gamify, b.gamify);
  const lastSync = runs.reduce((m, r) => (r.date > m ? r.date : m), gamify.lastSync);
  return {
    runs,
    sheets: mergeSheets(a.sheets, b.sheets),
    gamify: { ...gamify, lastSync },
    deep: mergeDeepBackups(a.deep, b.deep),
  };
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

/** What a sign-out's flush found. "nothing": the server already has everything.
 *  "synced": it did not, and does now. "failed": it did not, and still does not —
 *  offline, a dead token, no restore yet, or a push that timed out. */
export type FlushResult = "synced" | "nothing" | "failed";

/** Registered by the mounted hook, which owns the version/signature refs. */
let flusher: (() => Promise<FlushResult>) | null = null;

/** Test seam. */
export function _setFlusherForTests(f: (() => Promise<FlushResult>) | null): void {
  flusher = f;
}

/**
 * Upload whatever the server has not received, now, and say whether it landed.
 * Bounded: a sign-out on dead Wi-Fi must not hang on a request with no timeout of
 * its own. With no hook mounted (a test, a signed-out app) there is nothing to
 * flush and the answer is "nothing".
 */
export async function flushPracticeSync(timeoutMs = 5000): Promise<FlushResult> {
  if (!flusher) return "nothing";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FlushResult>((resolve) => {
    timer = setTimeout(() => resolve("failed"), timeoutMs);
  });
  try {
    return await Promise.race([flusher().catch((): FlushResult => "failed"), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** A push landed: the account's practice is on the server, so the hold, if any, is
 *  over and the next sign-out may purge. */
function landed(): void {
  accountScope.releasePractice(useCommunityAuth.getState().user?.username ?? null);
}

export function usePracticeSync(): void {
  const token = useCommunityAuth((s) => s.token);
  // The token we've finished restoring for; pushing is gated on this so we never
  // overwrite the account's backup with stale-empty local state before the pull.
  const restoredFor = useRef<string | null>(null);
  const lastSig = useRef<string | null>(null);
  // The version the server was at when we last read/wrote it, echoed on each write
  // for optimistic concurrency (0 = never synced this session).
  const versionRef = useRef<number>(0);

  // Restore: pull + merge + push, once per signed-in token (retrying the pull
  // while the server is unreachable rather than enabling pushes prematurely).
  useEffect(() => {
    if (!token) {
      restoredFor.current = null;
      lastSig.current = null;
      useSyncStatus.getState().markRestored(CHANNEL, null);
      return;
    }
    if (restoredFor.current === token) return;
    let cancelled = false;
    let retry: number | undefined;
    const attempt = async (): Promise<void> => {
      let res: { data: unknown; version: number };
      try {
        res = await community.getState(token);
      } catch {
        if (!cancelled) retry = window.setTimeout(() => void attempt(), RESTORE_RETRY_MS);
        return;
      }
      if (cancelled || useCommunityAuth.getState().token !== token) return;
      // Read the device AFTER the pull. There is no request timeout on getState, so
      // on school Wi-Fi this can be many seconds — long enough to finish a run — and
      // applySnapshot replaces history and gamification wholesale, so a snapshot
      // taken before the await silently threw that run and its XP away.
      const local = localSnapshot();
      const server = normalizeSnapshot(res.data);
      const merged = server ? mergeSnapshots(local, server) : local;
      applySnapshot(merged);
      versionRef.current = res.version;
      lastSig.current = snapshotSignature(merged);
      restoredFor.current = token; // pushes may flow now
      // …and anything waiting on the account's whole story can act (see
      // syncStatus): The Deep's adoption reads the stats exactly once.
      useSyncStatus.getState().markRestored(CHANNEL, token);
      try {
        await pushSnapshot(token, merged, versionRef, lastSig);
        landed();
      } catch {
        lastSig.current = null; // seeding failed — let the next change retry
      }
    };
    void attempt();
    return () => {
      cancelled = true;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [token]);

  // Push: any history/gamification change uploads a fresh snapshot (debounced,
  // de-duplicated by signature), but only after the restore for this token.
  useEffect(() => {
    if (!token) return;
    let timer: number | undefined;
    const schedule = () => {
      if (restoredFor.current !== token) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const snap = localSnapshot();
        const sig = snapshotSignature(snap);
        if (sig === lastSig.current) return;
        lastSig.current = sig;
        pushSnapshot(token, snap, versionRef, lastSig)
          .then(landed)
          .catch(() => {
            lastSig.current = null; // upload failed — retry on the next change
          });
      }, PUSH_DEBOUNCE_MS);
    };
    // The sign-out's flush: the same push, now, outside the debounce. Only after the
    // restore for this token — before it, the device may be BEHIND the server and a
    // push would overwrite the account's backup with stale-empty local state, which
    // is the one thing this hook exists to prevent; "failed" then keeps the local
    // copy, which is the right answer for an unknown.
    flusher = async () => {
      if (restoredFor.current !== token) return "failed";
      const snap = localSnapshot();
      const sig = snapshotSignature(snap);
      if (sig === lastSig.current) return "nothing";
      if (timer !== undefined) window.clearTimeout(timer);
      try {
        await pushSnapshot(token, snap, versionRef, lastSig);
        landed();
        return "synced";
      } catch {
        lastSig.current = null;
        return "failed";
      }
    };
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
      if (timer !== undefined) window.clearTimeout(timer);
      unsubHistory();
      unsubGamify();
      unsubDeep();
      unsubAwards();
      unsubWallet();
      unsubDrawn();
      unsubLook();
    };
  }, [token]);
}
