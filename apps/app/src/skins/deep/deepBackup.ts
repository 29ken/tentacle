/**
 * The Deep's progress, as a blob the account backs up (see usePracticeSync).
 *
 * Why: the ceremony ledger and the honors store were localStorage-only, so they
 * were a property of a DEVICE rather than of the player. Signing the same
 * account into a second phone met an empty ledger and re-ran adoption — Inky
 * hatched again, the first encounter played again, and rungs already retrieved
 * queued fresh ceremonies. A once-ever beat has to be once-ever per *player*.
 *
 * Progress merges here are a UNION that only ever adds: a beat seen on any
 * device is seen, a collected honor stays collected, an award is never
 * un-awarded. That matches the ladders' own earned-stays-earned contract, and
 * it means a stale device coming back online can't undo anything.
 *
 * Inky's LOOK rides along too, and it is the exception to that rule. What he
 * WEARS is earned — an accessory bought with practice, so ownership unions like
 * everything else (see glimmers). Which of them he has ON is a choice, and a
 * choice can't be unioned: one colourway at a time, one hat at a time. So the
 * look travels as a single stamped artefact and the newest one wins (see
 * mergeLook in useInkyLook). It is here rather than filed with the skin and the
 * theme because a dressed Inky is the player's, not the device's.
 */
import { emptyAwards, type AwardsState, type PieceProgress } from "./awards.ts";
import { emptyLedger, type DeepLedger } from "./deepState.ts";
import { emptyGacha, mergeGacha, normalizeGacha, type GachaState } from "./gacha.ts";
import { defaultLook, mergeLook, normalizeLook, type SavedLook } from "./useInkyLook.ts";

export interface DeepBackup {
  ledger: DeepLedger;
  awards: AwardsState;
  /** Accessory ids bought with glimmers. */
  unlocked: string[];
  /**
   * The Hatchery's append-only draw log, plus the two small maps that ride with
   * it. Every draw carries the price it was charged, so the glimmers the
   * Hatchery has taken are a fold over the log and never need banking; the
   * order is load-bearing, because the pity ladder is folded out of it too.
   */
  gacha: GachaState;
  /** His colourway and face, with the stamp that decides which device's
   *  version is the newer one. */
  look: SavedLook;
}

export function emptyDeepBackup(): DeepBackup {
  return {
    ledger: emptyLedger(),
    awards: emptyAwards(),
    unlocked: [],
    gacha: emptyGacha(),
    look: defaultLook(),
  };
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** The earlier of two optional ISO stamps — when a beat happened at all, it
 *  happened the FIRST time, not the last device to notice. */
function earliest(a: string | null, b: string | null): string | null {
  if (a == null) return b;
  if (b == null) return a;
  return a < b ? a : b;
}

/** The further of two growth notches — null being "not recorded here". */
function maxNotch(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

/** Order-preserving set union. */
function union(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

export function normalizeDeepBackup(data: unknown): DeepBackup {
  const empty = emptyDeepBackup();
  if (!data || typeof data !== "object") return empty;
  const d = data as Record<string, unknown>;
  const l = (d.ledger ?? {}) as Record<string, unknown>;
  const a = (d.awards ?? {}) as Record<string, unknown>;
  const pieces: Record<string, PieceProgress> = {};
  if (a.pieces && typeof a.pieces === "object" && !Array.isArray(a.pieces)) {
    for (const [k, v] of Object.entries(a.pieces as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const p = v as Record<string, unknown>;
      pieces[k] = {
        title: str(p.title) ?? "",
        days: strList(p.days).slice(0, 2),
        ready: str(p.ready),
      };
    }
  }
  const scales: Record<string, string> = {};
  if (a.scales && typeof a.scales === "object" && !Array.isArray(a.scales)) {
    for (const [k, v] of Object.entries(a.scales as Record<string, unknown>)) {
      if (typeof v === "string") scales[k] = v;
    }
  }
  return {
    ledger: {
      adopted: str(l.adopted),
      collected: strList(l.collected),
      hatchSeen: l.hatchSeen === true,
      encounterSeen: l.encounterSeen === true,
      // Absent from a blob written before the egg's arrival was a beat — an
      // account adopted back then has had its egg, so it is not owed again.
      eggArrived: l.eggArrived === undefined ? str(l.adopted) != null : l.eggArrived === true,
      // Absent from a blob written before growth was a beat: unknown, not -1.
      // The device baselines it against the player's own hours instead, so
      // signing in on a fresh phone can't queue up a life's worth of growths.
      grownTo: Number.isInteger(l.grownTo) ? (l.grownTo as number) : null,
    },
    awards: {
      initialized: str(a.initialized),
      first90: str(a.first90),
      pieces,
      scales,
      weekCount: Number.isFinite(a.weekCount) ? (a.weekCount as number) : 0,
      lastWeek: str(a.lastWeek),
      collected: strList(a.collected),
    },
    unlocked: strList(d.unlocked),
    // normalizeGacha adopts a v2 `won` array too, so a blob written before the
    // draw log still restores every draw it recorded — at the price v2 actually
    // charged, stamped per record.
    gacha: normalizeGacha(d.gacha ?? d),
    // Absent from a blob written before looks synced, which reads as "this
    // account has never dressed him" — so the device's own look survives the
    // first merge and is what gets uploaded.
    look: normalizeLook(d.look),
  };
}

/** Union two pieces' progress — the days that saw a clean take, and whether it
 *  reached recital-ready (capped at 2 days, which IS recital-ready). */
function mergePiece(a: PieceProgress | undefined, b: PieceProgress | undefined): PieceProgress {
  if (!a) return b!;
  if (!b) return a;
  const days = union(a.days, b.days).sort().slice(0, 2);
  return {
    title: a.title || b.title,
    days,
    // Two distinct days IS recital-ready, so a piece that only got there once
    // the two devices' days were pooled is stamped here rather than lost.
    ready: earliest(a.ready, b.ready) ?? (days.length >= 2 ? days[1] : null),
  };
}

export function mergeDeepBackups(a: DeepBackup, b: DeepBackup): DeepBackup {
  const pieceKeys = union(Object.keys(a.awards.pieces), Object.keys(b.awards.pieces));
  const pieces: Record<string, PieceProgress> = {};
  for (const k of pieceKeys) pieces[k] = mergePiece(a.awards.pieces[k], b.awards.pieces[k]);

  const scales: Record<string, string> = { ...a.awards.scales };
  for (const [k, date] of Object.entries(b.awards.scales)) {
    scales[k] = earliest(scales[k] ?? null, date)!;
  }

  return {
    ledger: {
      adopted: earliest(a.ledger.adopted, b.ledger.adopted),
      collected: union(a.ledger.collected, b.ledger.collected),
      // A vignette either device has played is spent — never show it twice.
      hatchSeen: a.ledger.hatchSeen || b.ledger.hatchSeen,
      encounterSeen: a.ledger.encounterSeen || b.ledger.encounterSeen,
      eggArrived: a.ledger.eggArrived || b.ledger.eggArrived,
      // Seen is seen: a growth watched on the phone is not owed again on the
      // iPad, so the pair takes the further of the two. Null is "this device
      // never recorded one" and simply loses to any real notch.
      grownTo: maxNotch(a.ledger.grownTo, b.ledger.grownTo),
    },
    awards: {
      initialized: earliest(a.awards.initialized, b.awards.initialized),
      first90: earliest(a.awards.first90, b.awards.first90),
      pieces,
      scales,
      // Perfect weeks are counted from each device's own studio buckets, so
      // until those minutes converge take the higher count and the later
      // watermark — the pair only ever moves forward.
      weekCount: Math.max(a.awards.weekCount, b.awards.weekCount),
      lastWeek:
        a.awards.lastWeek == null || b.awards.lastWeek == null
          ? (a.awards.lastWeek ?? b.awards.lastWeek)
          : a.awards.lastWeek > b.awards.lastWeek
            ? a.awards.lastWeek
            : b.awards.lastWeek,
      collected: union(a.awards.collected, b.awards.collected),
    },
    // Bought on either device, owned on both — nothing is ever repossessed.
    unlocked: union(a.unlocked, b.unlocked),
    // A join, not a union: ids merge, the K-minimum wins a conflict, and the
    // two day-maps take a per-key max. Idempotent, commutative and associative,
    // so re-merging a state with itself is a no-op — which matters, because that
    // happens on every restore and inside every 409 retry.
    gacha: mergeGacha(a.gacha, b.gacha),
    // …but how he is DRESSED is a choice, not a holding: newest wins, whole.
    look: mergeLook(a.look, b.look),
  };
}
