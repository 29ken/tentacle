/**
 * The home-screen widget strip. The quests section itself — streak hero,
 * level ring, today's quests and the medal cabinet — used to live here too;
 * the Account tab now draws that loop in its own panels (account/OverviewPanel,
 * account/BadgeCabinetView), so this file keeps only what Home mounts.
 */
import { type CSSProperties } from "react";
import { dailyQuests, questProgress } from "../state/quests.ts";
import { usePieceBests } from "../state/usePieceBests.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatPractisedTime, weekMs } from "../state/studioTime.ts";
import { dayOf, streakDays, type PracticeRun } from "../state/history.ts";
import { useGamification } from "../state/useGamification.ts";
import { useHistory } from "../state/useHistory.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { ClockIcon, PersonIcon } from "../ui/icons.tsx";
import { LevelRing, StreakFlame, streakColor, WeekDots } from "./widgets.tsx";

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
  // The tempo quest asks about a personal record, which the 200-run cache can
  // no longer answer once a player passes it — see state/usePieceBests. Read
  // above the signed-out return so the hook order never changes.
  const bests = usePieceBests();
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
  const quests = questProgress(dailyQuests(today), runs, now, bests);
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
          {/* The number paints at .widget-big in the streak hue and the unit is the small
              grey <em> after it, so the count stays OUTSIDE the em — one phrase inside it
              shrank the whole readout to unit size. The unit is a whole word rather than
              "day" + a spliced "s": the translator matches each text node exactly, and
              "day" / "days" are dictionary entries while "s" is not. */}
          {streak}
          <em>{streak === 1 ? " day" : " days"}</em>
        </span>
        <WeekDots runs={runs} compact frozen={frozen} />
      </span>
    </>
  );
}
