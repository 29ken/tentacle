/**
 * The glimmer balance, as every screen that shows it reads it.
 *
 * Derived, never banked (see glimmers.ts): what practice has earned, less what
 * has been spent. Kept in one hook so the purse in the home corner and the one
 * in the shop header can never disagree — including under the testing panel,
 * which dials what practice has EARNED while spending still comes off it.
 *
 * Lives outside glimmers.ts on purpose: that module is pure arithmetic and is
 * unit-tested under plain node, so it must not pull in the browser-backed
 * stores this hook subscribes to.
 */
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { balanceOf, spentGlimmers, useGlimmers } from "./glimmers.ts";

export function useGlimmerBalance(): number {
  const totals = useStudioSession((s) => s.totals);
  const unlocked = useGlimmers((s) => s.unlocked);
  const previewOn = usePreviewStats((s) => s.on);
  const previewGlimmers = usePreviewStats((s) => s.glimmers);
  return previewOn ? previewGlimmers - spentGlimmers(unlocked) : balanceOf(totals, unlocked);
}
