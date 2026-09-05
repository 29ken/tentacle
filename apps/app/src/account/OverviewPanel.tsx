/**
 * Account → Overview: the motivation loop, in the terms the app runs on today.
 *
 * The loop used to be drawn XP-first (a level ring, "+25 XP" on every quest)
 * while the rest of the app had moved on to practice TIME: the Studio clock is
 * what the week is measured in, glimmers ✦ are what it pays, and Inky grows
 * on lifetime hours. So the order here is the week (time), the streak
 * (turning up), what it earned (✦ + Inky's growth — or the level, on the
 * classic skin where that is still the reward), today's quests, and the
 * medal cabinet. Nothing here talks to the server.
 */
import type { CSSProperties } from "react";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useHistory } from "../state/useHistory.ts";
import { useGamification } from "../state/useGamification.ts";
import { useTheme } from "../state/useTheme.ts";
import { useDeepState } from "../skins/deep/deepState.ts";
import { useHeroStats } from "../skins/useHeroStats.ts";
import { useEarnCtx, useGlimmerBalance } from "../skins/deep/useGlimmerBalance.ts";
import { earnedOnDay } from "../skins/deep/glimmers.ts";
import { GROWTH, growthNotch, inkyStage, type InkyStage } from "../skins/deep/inkyStages.ts";
import { weekBars } from "../studio/studioStats.ts";
import { dayKey } from "../state/studioTime.ts";
import { dayOf } from "../state/history.ts";
import {
  QUEST_GLIMMERS,
  dailyQuests,
  hoursToRollover,
  levelFromXp,
  questProgress,
} from "../state/quests.ts";
import { ACHIEVEMENTS, closestAchievement, recentlyUnlocked } from "../state/achievements.ts";
import { GlyphIcon, LevelRing, StreakWidget } from "../quests/widgets.tsx";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { appLocale } from "../i18n.ts";
import { WeekBars } from "./charts.tsx";
import { deltaLabel, hoursLabel, minutesLabel, nextPayout, weekSummary } from "./insights.ts";

/** The name of each Inky edition, for the header line and the Inky tile. */
export const INKY_EDITION: Record<InkyStage, string> = {
  egg: "Egg",
  inklet: "Inklet",
  settler: "Settler",
  juvenile: "Juvenile",
  grown: "Grown",
  deep: "Deep Inky",
};

/** The heading row of a card doubles as its control (the cabinet opens from
 *  it), so it drops the button chrome and reads as the heading it is. */
const HEAD_BTN: CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  width: "100%",
  minHeight: 0,
  font: "inherit",
  color: "inherit",
  textAlign: "left",
  cursor: "pointer",
};

export function OverviewPanel({ onOpenBadges }: { onOpenBadges: () => void }) {
  const totals = useStudioSession((s) => s.totals);
  const runs = useHistory((s) => s.runs);
  const xp = useGamification((s) => s.xp);
  const bestStreak = useGamification((s) => s.bestStreak);
  const unlocked = useGamification((s) => s.unlocked);
  const lifetime = useGamification((s) => s.totals);
  const skin = useTheme((s) => s.skin);
  const adopted = useDeepState((s) => s.adopted);
  // Inky and the purse only mean something once The Deep has an Inky to spend
  // on; on the classic skin the level is still the reward the loop pays.
  const hasInky = skin === "deep" && adopted != null;

  const now = new Date();
  const week = weekSummary(totals.daily, now);
  const quests = questProgress(dailyQuests(dayOf(now.toISOString())), runs, now);
  const doneCount = quests.filter((q) => q.done).length;
  const { level } = levelFromXp(xp);
  const badges = ACHIEVEMENTS.filter((a) => a.id in unlocked).length;
  const ctx = { totals: lifetime, bestStreak, xp, level, practiceMs: totals.lifetimeMs };
  const closest = closestAchievement(ctx, unlocked);
  const recent = recentlyUnlocked(unlocked, now);

  return (
    <>
      <section className="panel">
        <div className="acct-card-head">
          <strong>This week</strong>
          <span className="hint" style={{ margin: 0 }}>
            {deltaLabel(week.thisWeekMs, week.lastWeekMs)}
          </span>
        </div>
        <div className="acct-week">
          <div className="acct-week-figure">
            <span className="acct-big">{minutesLabel(week.thisWeekMs)}</span>
            <span className="hint" style={{ margin: 0 }}>
              {week.activeDays} of 7 days · today {minutesLabel(week.todayMs)}
            </span>
          </div>
          <WeekBars bars={weekBars(totals, now)} />
        </div>
      </section>

      <div className="panel quests-hero">
        <StreakWidget />
      </div>

      {hasInky ? <DeepRewards totals={totals} /> : <ClassicRewards xp={xp} bestStreak={bestStreak} />}

      <section className="panel">
        <div className="acct-card-head">
          <strong>Today’s quests</strong>
          <span className="streak-chip">
            {doneCount}/{quests.length}
          </span>
        </div>
        <ul className="acct-quests">
          {quests.map((q) => {
            const pct = Math.round((q.progress / q.def.target) * 100);
            return (
              <li key={q.def.id} className={["acct-quest", q.done ? "is-done" : ""].join(" ")}>
                <span className="acct-quest-glyph" aria-hidden="true">
                  {q.done ? (
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 10.5l4 4 8-9" />
                    </svg>
                  ) : (
                    <GlyphIcon glyph={q.def.glyph} />
                  )}
                </span>
                <span className="acct-quest-text">
                  <span className="acct-quest-title">{q.def.title}</span>
                  <span className="acct-quest-blurb">{q.def.blurb}</span>
                  <span className="acct-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <i style={{ width: `${pct}%` }} />
                  </span>
                </span>
                <span className="acct-quest-meta mono">
                  {q.progress}/{q.def.target}
                  <em>✦{QUEST_GLIMMERS}</em>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="hint" style={{ marginTop: 10 }}>
          New quests in {hoursToRollover(now)}h — each pays the moment you complete it, in any section.
        </p>
      </section>

      <section className="panel">
        <button style={HEAD_BTN} className="acct-card-head" onClick={onOpenBadges} aria-label="Open the achievement cabinet">
          <strong>Achievements</strong>
          <span className="row" style={{ gap: 8, flex: "none" }}>
            <span className="streak-chip">
              {badges}/{ACHIEVEMENTS.length}
            </span>
            <span aria-hidden="true" style={{ display: "inline-flex", color: "var(--md-on-surface-variant)" }}>
              <ChevronRightIcon />
            </span>
          </span>
        </button>
        {recent.length > 0 && (
          <ul className="acct-recent">
            {recent.slice(0, 3).map(({ def, at }) => (
              <li key={def.id} className={`acct-recent-item badge-${def.tier}`}>
                <span className="acct-recent-glyph" aria-hidden="true">
                  <GlyphIcon glyph={def.glyph} />
                </span>
                <span className="acct-recent-title">{def.title}</span>
                <span className="hint" style={{ margin: 0 }}>
                  {new Date(at).toLocaleDateString(appLocale(), { month: "short", day: "numeric" })}
                </span>
              </li>
            ))}
          </ul>
        )}
        {closest ? (
          <div className="acct-closest">
            <span className="acct-recent-glyph" aria-hidden="true">
              <GlyphIcon glyph={closest.def.glyph} />
            </span>
            <span className="acct-closest-text">
              <span>
                Closest: <strong>{closest.def.title}</strong>
              </span>
              <span className="acct-progress" role="progressbar" aria-valuenow={Math.round((closest.current / closest.target) * 100)} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: `${Math.min(100, Math.round((closest.current / closest.target) * 100))}%` }} />
              </span>
              <span className="hint" style={{ margin: 0 }}>
                {closest.current.toLocaleString(appLocale())} / {closest.target.toLocaleString(appLocale())}
                {closest.unit ? ` ${closest.unit}` : ""} — {closest.def.blurb.toLowerCase()}
              </span>
            </span>
          </div>
        ) : (
          <p className="hint" style={{ margin: "8px 0 0" }}>
            {badges === ACHIEVEMENTS.length ? "Every badge earned." : "Play a take to start on your first badge."}
          </p>
        )}
      </section>
    </>
  );
}

/** ✦ purse + Inky's growth — The Deep's two rewards for the time. */
function DeepRewards({ totals }: { totals: { daily: Record<string, number>; lifetimeMs: number } }) {
  const balance = useGlimmerBalance();
  const ctx = useEarnCtx();
  const stats = useHeroStats();
  const today = dayKey();
  const todayMs = totals.daily[today] ?? 0;
  const earnedToday = earnedOnDay(todayMs, today, ctx);
  const next = nextPayout(todayMs, today, ctx);

  const stage = inkyStage(stats);
  const notch = growthNotch(stats);
  const cur = GROWTH[Math.max(0, notch)];
  const nextNotch = notch >= 0 ? GROWTH[notch + 1] : GROWTH[0];
  const hours = stats.lifetimeMin / 60;
  const frac = nextNotch ? Math.min(1, Math.max(0, (hours - cur.hours) / (nextNotch.hours - cur.hours || 1))) : 1;

  return (
    <div className="acct-grid2">
      <div className="acct-tile">
        <span className="acct-tile-label">Glimmers</span>
        <span className="acct-tile-big">
          <i className="acct-glim" aria-hidden="true">
            ✦
          </i>
          {balance.toLocaleString(appLocale())}
        </span>
        <span className="acct-tile-sub">
          {earnedToday > 0 ? `✦${earnedToday} earned today` : "Nothing earned yet today"}
          {next ? ` · ✦${next.pays} at ${next.atMin} min` : " · day’s reward complete"}
        </span>
      </div>
      <div className="acct-tile">
        <span className="acct-tile-label">Inky</span>
        <span className="acct-tile-big">{INKY_EDITION[stage]}</span>
        <span className="acct-progress" role="progressbar" aria-valuenow={Math.round(frac * 100)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${Math.round(frac * 100)}%` }} />
        </span>
        <span className="acct-tile-sub">
          {stage === "egg"
            ? "Any practice hatches the egg"
            : nextNotch
              ? `${hoursLabel(stats.lifetimeMin * 60_000)} · grows again at ${nextNotch.hours}h`
              : `${hoursLabel(stats.lifetimeMin * 60_000)} · fully grown`}
        </span>
      </div>
    </div>
  );
}

/** The classic skin's reward for the time: the level, and the record streak. */
function ClassicRewards({ xp, bestStreak }: { xp: number; bestStreak: number }) {
  const { level, into, toNext } = levelFromXp(xp);
  return (
    <div className="acct-grid2">
      <div className="acct-tile acct-tile-row">
        <LevelRing xp={xp} size={56} />
        <span className="acct-tile-text">
          <span className="acct-tile-label">Level</span>
          <span className="acct-tile-big">{level}</span>
          <span className="acct-tile-sub">
            {into}/{toNext} XP to {level + 1}
          </span>
        </span>
      </div>
      <div className="acct-tile">
        <span className="acct-tile-label">Best streak</span>
        <span className="acct-tile-big">
          {bestStreak}
          <em className="acct-unit"> day{bestStreak === 1 ? "" : "s"}</em>
        </span>
        <span className="acct-tile-sub">{bestStreak > 0 ? "Your longest run of graded days" : "Play a take today to start one"}</span>
      </div>
    </div>
  );
}
