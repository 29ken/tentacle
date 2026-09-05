import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatPractisedTime } from "../state/studioTime.ts";
import { HistoryView } from "../history/HistoryView.tsx";
import { QuestsView } from "../quests/QuestsView.tsx";
import { YourSkillsCard } from "./YourSkillsCard.tsx";
import { Avatar } from "../community/CommunityView.tsx";
import { ChevronRightIcon, PersonIcon } from "../ui/icons.tsx";
import { appLocale } from "../i18n.ts";

/**
 * Account — the player's personal hub: a profile header, the full gamification
 * view (streak, level, today's quests, badge cabinet) and practice history, with
 * a route into the community sign-in. Composes the existing QuestsView +
 * HistoryView so the motivation loop and the trends live in one tab.
 *
 * Tapping the header (when signed in) opens your public profile — the
 * name/username/followers view others see, with your badges and repertoire. It
 * is drawn by Community (a profile is a Community screen) but opens HERE, as a
 * pushed screen over this tab, beside "Your growth" and "Your playing": it is
 * your own profile, so it belongs where you tapped, not a tab away.
 *
 * Level, XP, quests and history belong to the account: they show only while
 * signed in. Signed out, the tab is a clean sign-in prompt — no stale numbers
 * from a session that's no longer yours.
 *
 * "Your growth over time" opens the lifelong timeline. It is a separate screen
 * rather than another panel here because it reads the SERVER record (uncapped
 * session log + skill trends), while the views below read this device's
 * 200-run cache — different depths, so they shouldn't sit in one scroll.
 */
export function AccountView({
  onSignIn,
  onOpenProfile,
  onOpenGrowth,
  onOpenSkills,
}: {
  onSignIn: () => void;
  onOpenProfile: () => void;
  onOpenGrowth: () => void;
  /** Opens the full "Your playing" breakdown from the skills card. */
  onOpenSkills?: () => void;
}) {
  const xp = useGamification((s) => s.xp);
  const { level } = levelFromXp(xp);
  const user = useCommunityAuth((s) => s.user);
  const token = useCommunityAuth((s) => s.token);
  const signedIn = token != null && user != null;
  // Practised time: prefer the server's lifetime total (cross-device), fall back
  // to this device's local Studio total until the account has synced.
  const localMinutes = useStudioSession((s) => Math.round(s.totals.lifetimeMs / 60_000));
  const practisedMinutes = user?.total_minutes ?? localMinutes;

  // Signed out: no personal data — just an invitation to sign in.
  if (!signedIn) {
    return (
      <div className="panel account-head">
        <span className="account-avatar" aria-hidden="true">
          <PersonIcon filled />
        </span>
        <div className="account-id">
          <strong>Your profile</strong>
          <span className="hint" style={{ margin: 0 }}>
            Sign in to see your level, XP, quests and history.
          </span>
        </div>
        <button className="tonal" onClick={onSignIn}>
          Sign in
        </button>
      </div>
    );
  }

  return (
    <>
      <button
        className="panel account-head account-head-btn"
        onClick={onOpenProfile}
        aria-label="Open your public profile"
      >
        {/* Same face as everywhere else: the picture when set, else the
            initial-letter circle — not a generic person glyph. */}
        <Avatar name={user.display_name} size={52} url={user.avatar || undefined} />
        <div className="account-id">
          <strong>{user.display_name}</strong>
          <span className="post-handle mono">@{user.username}</span>
          <span className="hint" style={{ margin: 0 }}>
            Level {level} · {xp.toLocaleString(appLocale())} XP
            {practisedMinutes > 0 && ` · ${formatPractisedTime(practisedMinutes)} practised`}
          </span>
        </div>
        <span className="account-head-go" aria-hidden="true">
          <ChevronRightIcon />
        </span>
      </button>

      {/* Motivation loop first (streak, level, today's quests, achievement
          cabinet), then the "Analytics & History" group — growth, the skills
          radar and practice history. */}
      <QuestsView />

      <div className="row" style={{ margin: "18px 4px 4px" }}>
        <strong style={{ fontSize: "1.05rem" }}>Analytics &amp; History</strong>
      </div>

      <button
        className="panel account-head account-head-btn"
        onClick={onOpenGrowth}
        aria-label="Open your growth over time"
      >
        <div className="account-id">
          <strong>Your growth over time</strong>
          <span className="hint" style={{ margin: 0 }}>
            Lifetime hours, repertoire, skills and lessons — kept with your account, not this phone.
          </span>
        </div>
        <span className="account-head-go" aria-hidden="true">
          <ChevronRightIcon />
        </span>
      </button>

      <YourSkillsCard token={token} onOpenSkills={onOpenSkills} />

      <HistoryView />
    </>
  );
}
