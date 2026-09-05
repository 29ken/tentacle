/**
 * Quests section — the motivation loop in one place: streak hero (mascot +
 * week dots), level ring + lifetime stats, today's three quests, and the
 * achievement medal cabinet. All data derives from practice history + the
 * persisted gamification store; nothing here talks to the server.
 */
import { type CSSProperties } from "react";
import { dailyQuests, hoursToRollover, levelFromXp, questProgress } from "../state/quests.ts";
import {
  ACHIEVEMENTS,
  closestAchievement,
  recentlyUnlocked,
  TIER_LABEL,
  TIER_ORDER,
  type Tier,
} from "../state/achievements.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatPractisedTime, weekMs } from "../state/studioTime.ts";
import { dayOf, streakDays, type PracticeRun } from "../state/history.ts";
import { useGamification } from "../state/useGamification.ts";
import { useHistory } from "../state/useHistory.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { useAchievementsOpen } from "../state/useAchievementsOpen.ts";
import { tapLight } from "../ui/haptics.ts";
import { ChevronRightIcon, ClockIcon, PersonIcon } from "../ui/icons.tsx";
import {
  Badge,
  GlyphIcon,
  LevelRing,
  QuestCard,
  StreakFlame,
  streakColor,
  StreakWidget,
  WeekDots,
} from "./widgets.tsx";
import { appLocale } from "../i18n.ts";

/** One-line "what this tier is" caption under each group heading. */
const TIER_BLURB: Record<Tier, string> = {
  bronze: "Easy wins to get you going",
  silver: "Intermediate goals",
  gold: "The long-haul mastery badges",
};

/** The cabinet's fold control is the panel's own heading row, so it strips the
 *  button chrome and inherits the panel's text rather than looking like a
 *  control bolted on top of the heading. */
const HEADER_BTN: CSSProperties = {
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

export function QuestsView() {
  const runs = useHistory((s) => s.runs);
  const xp = useGamification((s) => s.xp);
  const bestStreak = useGamification((s) => s.bestStreak);
  const unlocked = useGamification((s) => s.unlocked);
  const totals = useGamification((s) => s.totals);
  const practiceMs = useStudioSession((s) => s.totals.lifetimeMs);
  // Whether the medal cabinet is unfolded — restored from however the player
  // left it last time (see useAchievementsOpen).
  const achievementsOpen = useAchievementsOpen((s) => s.open);
  const setAchievementsOpen = useAchievementsOpen((s) => s.setOpen);

  const now = new Date();
  const quests = questProgress(dailyQuests(dayOf(now.toISOString())), runs, now);
  const doneCount = quests.filter((q) => q.done).length;
  const { level, into, toNext } = levelFromXp(xp);
  const badges = ACHIEVEMENTS.filter((a) => a.id in unlocked).length;

  // Context shared by every locked-badge progress bar + the "closest" nudge.
  const ctx = { totals, bestStreak, xp, level, practiceMs };
  const closest = closestAchievement(ctx, unlocked);
  const recent = recentlyUnlocked(unlocked, now);

  return (
    <>
      <div className="panel quests-hero">
        <StreakWidget />
      </div>

      <div className="panel quests-stats">
        <LevelRing xp={xp} />
        <div className="quests-stat">
          <strong style={{ display: "block" }}>Level {level}</strong>
          <span className="hint" style={{ margin: 0 }}>
            {into}/{toNext} XP to level {level + 1} · {xp} XP total
          </span>
        </div>
        <div className="quests-chips">
          <span className="streak-chip">
            {badges}/{ACHIEVEMENTS.length} badges
          </span>
          {bestStreak > 1 && <span className="streak-chip">best streak {bestStreak}</span>}
          {practiceMs >= 60_000 && (
            <span className="streak-chip">
              {formatPractisedTime(Math.floor(practiceMs / 60_000))} practised
            </span>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="row">
          <strong>Today’s quests</strong>
          <span className="streak-chip">{doneCount}/{quests.length}</span>
        </div>
        <ul className="quest-list">
          {quests.map((q) => (
            <QuestCard key={q.def.id} q={q} />
          ))}
        </ul>
        <p className="hint" style={{ marginTop: 10 }}>
          New quests in {hoursToRollover(now)}h — they pay XP the moment you complete them, in any
          section.
        </p>
      </div>

      <div className="panel">
        {/* The cabinet folds — see useAchievementsOpen for why it remembers. The
            header stays a full-width row so the whole line is the hit target. */}
        <button
          className="row"
          style={HEADER_BTN}
          onClick={() => {
            tapLight();
            setAchievementsOpen(!achievementsOpen);
          }}
          aria-expanded={achievementsOpen}
          // Only points at the cabinet while it exists — folded, it is unmounted.
          aria-controls={achievementsOpen ? "achievement-cabinet" : undefined}
        >
          <strong>Achievements</strong>
          <span className="row" style={{ gap: 8, flex: "none" }}>
            <span className="streak-chip">{badges}/{ACHIEVEMENTS.length}</span>
            <span
              aria-hidden="true"
              style={{
                display: "inline-flex",
                color: "var(--md-on-surface-variant)",
                transform: achievementsOpen ? "rotate(90deg)" : "none",
                transition: "transform 160ms ease",
              }}
            >
              <ChevronRightIcon />
            </span>
          </span>
        </button>
        {achievementsOpen && (
          <div id="achievement-cabinet">
            {recent.length > 0 && (
              <div className="badge-recent">
                <span className="badge-recent-head hint">Just earned</span>
                <ul className="badge-recent-list">
                  {recent.slice(0, 4).map(({ def, at }) => (
                    <li key={def.id} className={`badge-recent-item badge-${def.tier}`}>
                      <span className="badge-recent-glyph" aria-hidden="true">
                        <GlyphIcon glyph={def.glyph} />
                      </span>
                      <span className="badge-recent-title">{def.title}</span>
                      <span className="badge-recent-when hint">
                        {new Date(at).toLocaleDateString(appLocale(), {
                          month: "short",
                          day: "numeric",
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {closest && (
              <div className="closest-badge">
                <span className="closest-glyph" aria-hidden="true">
                  <GlyphIcon glyph={closest.def.glyph} />
                </span>
                <span className="closest-text">
                  <strong>Closest: {closest.def.title}</strong>
                  <span className="hint" style={{ margin: 0 }}>
                    {closest.current.toLocaleString(appLocale())} / {closest.target.toLocaleString(appLocale())}
                    {closest.unit ? ` ${closest.unit}` : ""} — {closest.def.blurb.toLowerCase()}
                  </span>
                </span>
              </div>
            )}
            {TIER_ORDER.map((tier) => {
              const defs = ACHIEVEMENTS.filter((a) => a.tier === tier);
              const got = defs.filter((a) => a.id in unlocked).length;
              return (
                <section key={tier} className={`badge-tier badge-tier-${tier}`}>
                  <div className="badge-tier-head">
                    <span className={`tier-pip tier-${tier}`} aria-hidden="true" />
                    <span className="badge-tier-name">{TIER_LABEL[tier]}</span>
                    <span className="badge-tier-blurb hint">{TIER_BLURB[tier]}</span>
                    <span className="streak-chip">
                      {got}/{defs.length}
                    </span>
                  </div>
                  <ul className="badge-grid">
                    {defs.map((a) => (
                      <Badge
                        key={a.id}
                        def={a}
                        unlockedDate={unlocked[a.id]}
                        progress={a.progress?.(ctx)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The home-screen widget strip: a compact streak tile (mini mascot + dots), a
 * this-week practice-time tile (the studio clock's Monday-started total), and a
 * today tile (quest count + level ring).
 *
 * Signed in the strip is a READOUT, not a control: all three tiles used to be one
 * big button that sent you to the account tab, which read as three buttons that
 * all did the same surprising thing. It no longer takes a tap and carries no
 * button affordance. Signed out the slot is still a genuine call to action — one
 * "Sign in" card that opens Welcome — so that one stays a button.
 */
export function HomeWidgets({ onOpen, onSignIn }: { onOpen: () => void; onSignIn?: () => void }) {
  const token = useCommunityAuth((s) => s.token);
  const user = useCommunityAuth((s) => s.user);
  const signedIn = token != null && user != null;
  const runs = useHistory((s) => s.runs);
  const xp = useGamification((s) => s.xp);
  const frozenDays = useGamification((s) => s.frozenDays);
  // Select the whole minutes, not the totals object: a live studio session
  // accrues every tick, and only a minute rolling over changes what's drawn.
  const weekMin = useStudioSession((s) => Math.floor(weekMs(s.totals) / 60_000));

  // Streak, quests and level belong to the account — signed out (including after
  // skipping Welcome) the slot becomes a sign-in invite that opens Welcome.
  if (!signedIn) {
    return (
      <button
        className="home-widgets home-widgets-cta"
        onClick={onSignIn ?? onOpen}
        aria-label="Sign in to track your streak, XP and quests"
      >
        <span className="widget">
          <span className="widget-cta-icon" aria-hidden="true">
            <PersonIcon filled />
          </span>
          <span className="widget-figures">
            <span className="widget-big">Sign in</span>
            <span className="widget-sub">Track your streak, XP &amp; quests</span>
          </span>
        </span>
      </button>
    );
  }

  const now = new Date();
  const today = dayOf(now.toISOString());
  const quests = questProgress(dailyQuests(today), runs, now);
  const doneCount = quests.filter((q) => q.done).length;
  // Quests warm from light red (none done) to green (all done).
  const questRatio = quests.length ? doneCount / quests.length : 0;
  const questColor = `hsl(${Math.round(questRatio * 130)}, 62%, ${Math.round(52 - questRatio * 9)}%)`;

  return (
    <div className="home-widgets">
      <span className="widget widget-streak">
        <Mini runs={runs} frozen={new Set(frozenDays)} />
      </span>
      <span className="widget widget-week">
        <span className="widget-glyph" aria-hidden="true">
          <ClockIcon />
        </span>
        <span className="widget-figures">
          <span className="widget-label">This week</span>
          <span className="widget-big">{formatPractisedTime(weekMin)}</span>
          <span className="widget-sub">practised</span>
        </span>
      </span>
      <span className="widget widget-today">
        <span className="widget-label">Today</span>
        <span className="widget-big" style={{ color: questColor }}>
          {doneCount}/{quests.length}
        </span>
        <span className="widget-sub">quests</span>
        <LevelRing xp={xp} size={44} />
      </span>
    </div>
  );
}

function Mini({ runs, frozen }: { runs: PracticeRun[]; frozen: ReadonlySet<string> }) {
  const streakOverride = useStreakOverride((s) => s.value);
  const streak = streakOverride != null ? streakOverride : streakDays(runs, new Date(), frozen);
  return (
    <>
      <StreakFlame streak={streak} />
      <span className="widget-figures" style={{ "--streak-hue": streakColor(streak) } as CSSProperties}>
        <span className="widget-big" style={{ color: "var(--streak-hue)" }}>
          {streak}
          <em> day{streak === 1 ? "" : "s"}</em>
        </span>
        <WeekDots runs={runs} compact frozen={frozen} />
      </span>
    </>
  );
}
