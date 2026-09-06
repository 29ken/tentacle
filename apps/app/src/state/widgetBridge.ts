/**
 * Home-screen widget bridge. buildWidgetSnapshot() distills practice history
 * into the small JSON the iOS WidgetKit extension renders (streak, week dots,
 * today's quests, level); publishWidgetSnapshot() hands it to the native
 * WidgetBridge plugin (ios/App/App/WidgetBridgePlugin.swift), which stores it
 * in the App Group and reloads the widgets.
 *
 * The builder is pure (tested); the publisher is fire-and-forget, loads
 * @capacitor/core lazily (so tests and SSR never touch it) and is a no-op
 * everywhere but iOS — widgets are decoration and must never break practice.
 */
import { dayOf, streakDays, type PieceBestsMap, type PracticeRun } from "./history.ts";
import { dailyQuests, levelFromXp, questProgress } from "./quests.ts";

export interface WidgetSnapshot {
  day: string;
  streak: number;
  practicedToday: boolean;
  questsDone: number;
  questsTotal: number;
  quests: { title: string; done: boolean }[];
  level: number;
  xpInto: number;
  xpToNext: number;
  /** Last 7 local days, oldest → today. */
  weekDots: boolean[];
}

export function buildWidgetSnapshot(
  runs: PracticeRun[],
  xp: number,
  now: Date = new Date(),
  frozen: ReadonlySet<string> = new Set(),
  bests: PieceBestsMap = {},
): WidgetSnapshot {
  const day = dayOf(now.toISOString());
  const practicedDays = new Set(runs.map((r) => dayOf(r.date)));
  const weekDots: boolean[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    weekDots.push(practicedDays.has(dayOf(d.toISOString())));
  }
  const quests = questProgress(dailyQuests(day), runs, now, bests);
  const { level, into, toNext } = levelFromXp(xp);
  return {
    day,
    streak: streakDays(runs, now, frozen),
    practicedToday: practicedDays.has(day),
    questsDone: quests.filter((q) => q.done).length,
    questsTotal: quests.length,
    quests: quests.map((q) => ({ title: q.def.title, done: q.done })),
    level,
    xpInto: into,
    xpToNext: toNext,
    weekDots,
  };
}

interface WidgetBridgePlugin {
  /** Either half may be sent alone — see WidgetBridgePlugin.swift. */
  update(options: { snapshot?: string; skin?: string }): Promise<void>;
}

/** Resolved once: the plugin on iOS, null elsewhere (undefined = not yet). */
let bridge: WidgetBridgePlugin | null | undefined;

async function send(options: { snapshot?: string; skin?: string }): Promise<void> {
  try {
    if (bridge === undefined) {
      const { Capacitor, registerPlugin } = await import("@capacitor/core");
      bridge =
        Capacitor.getPlatform() === "ios"
          ? registerPlugin<WidgetBridgePlugin>("WidgetBridge")
          : null;
    }
    await bridge?.update(options);
  } catch {
    /* older shell without the plugin, or no widgets — never surface this */
  }
}

export async function publishWidgetSnapshot(snapshot: WidgetSnapshot): Promise<void> {
  await send({ snapshot: JSON.stringify(snapshot) });
}

/**
 * Tell the widgets which identity to wear. Sent on its own rather than folded
 * into the snapshot: the skin changes when the player picks one, which is
 * nowhere near when practice history changes, and waiting for the next run to
 * publish would leave the widget in the old colours until then.
 */
export async function publishWidgetSkin(skin: string): Promise<void> {
  await send({ skin });
}
