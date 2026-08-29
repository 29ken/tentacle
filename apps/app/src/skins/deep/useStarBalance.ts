/**
 * The star purse, as every screen that shows it reads it.
 *
 * Derived, never banked (see stars.ts): what practice has earned, less one star
 * for each part the Hatchery has handed over. Lives outside stars.ts on purpose
 * — that module is pure arithmetic and is unit-tested under plain node, so it
 * must not pull in the browser-backed stores this hook subscribes to. The same
 * split glimmers.ts / useGlimmerBalance.ts already uses.
 */
import { dayKey } from "../../state/studioTime.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { useDeepState } from "./deepState.ts";
import { useGacha } from "./gacha.ts";
import { earnedStars, forcedStars, starBalance } from "./stars.ts";

/**
 * The purse right now, read imperatively.
 *
 * A draw must bill against THIS, not against a balance captured in a render
 * closure: a sync hydrate or a fast double-tap between render and click would
 * otherwise overdraw, invisibly, because the balance is clamped at zero.
 */
export function currentStars(): number {
  const totals = useStudioSession.getState().totals;
  const from = useDeepState.getState().hatcheryFrom;
  const won = useGacha.getState().won;
  const preview = usePreviewStats.getState();
  return preview.starsOn
    ? forcedStars(preview.stars, won)
    : starBalance(earnedStars(totals, from, dayKey()), won);
}

export function useStarBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const from = useDeepState((s) => s.hatcheryFrom);
  const won = useGacha((s) => s.won);
  // A third switch beside the record and the glimmer purse: it fakes what
  // practice EARNED, never the balance, so won.length still comes off it and
  // the override can never mint a draw.
  const forced = usePreviewStats((s) => s.starsOn);
  const dialled = usePreviewStats((s) => s.stars);
  return forced ? forcedStars(dialled, won) : starBalance(earnedStars(totals, from, dayKey()), won);
}
