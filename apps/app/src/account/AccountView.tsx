import { useState } from "react";
import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { formatPractisedTime } from "../state/studioTime.ts";
import { useTheme } from "../state/useTheme.ts";
import { useDeepState } from "../skins/deep/deepState.ts";
import { useHeroStats } from "../skins/useHeroStats.ts";
import { inkyStage } from "../skins/deep/inkyStages.ts";
import { Avatar } from "../community/CommunityView.tsx";
import { ChevronRightIcon, PersonIcon } from "../ui/icons.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { INKY_EDITION, OverviewPanel } from "./OverviewPanel.tsx";
import { StatsPanel } from "./StatsPanel.tsx";
import { HistoryPanel } from "./HistoryPanel.tsx";

type AccountTab = "overview" | "stats" | "history";

const TABS: { id: AccountTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "stats", label: "Stats" },
  { id: "history", label: "History" },
];

/**
 * Account — the player's own record, in three readings.
 *
 *   • Overview — the motivation loop as the app runs it today: this week's
 *     practice time, the streak, what the time earned (✦ glimmers and Inky's
 *     growth on The Deep; the level on the classic skin), today's quests and
 *     the medal cabinet's latest.
 *   • Stats — the record drawn: a practice calendar, the weekly trend, the
 *     score line, the pieces, the habits, then the server-backed skill radar
 *     and the lifelong growth timeline.
 *   • History — every take, organised by piece or by day, with a filter, a
 *     search and a sort.
 *
 * One scroll used to hold all of it, XP first; the tabs give each reading
 * room and put the time-based loop (Studio clock, glimmers, Inky) where the
 * old XP ring was.
 *
 * Tapping the header (when signed in) opens your public profile — drawn by
 * Community (a profile is a Community screen) but pushed HERE, over this tab,
 * because it is your own profile and belongs where you tapped.
 *
 * Everything below the header belongs to the account: it shows only while
 * signed in. Signed out, the tab is a clean sign-in prompt — no stale numbers
 * from a session that's no longer yours.
 */
export function AccountView({
  onSignIn,
  onOpenProfile,
  onOpenGrowth,
  onOpenSkills,
  onOpenBadges,
}: {
  onSignIn: () => void;
  onOpenProfile: () => void;
  onOpenGrowth: () => void;
  /** Opens the full "Your playing" breakdown from the skills card. */
  onOpenSkills?: () => void;
  /** Opens the full achievement cabinet. */
  onOpenBadges: () => void;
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
  const skin = useTheme((s) => s.skin);
  const adopted = useDeepState((s) => s.adopted);
  const stats = useHeroStats();
  const hasInky = skin === "deep" && adopted != null;

  const [tab, setTab] = useState<AccountTab>("overview");
  // A piece tapped on Stats opens expanded on History; cleared on any manual
  // tab change so it doesn't re-open every time History is revisited.
  const [historyFocus, setHistoryFocus] = useState<string | null>(null);
  const selectTab = (id: AccountTab) => {
    setHistoryFocus(null);
    setTab(id);
  };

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
            Sign in to see your week, streak, quests and history.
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
            {practisedMinutes > 0 ? `${formatPractisedTime(practisedMinutes)} practised · ` : ""}
            {hasInky ? `${INKY_EDITION[inkyStage(stats)]} Inky` : `Level ${level}`}
          </span>
        </div>
        <span className="account-head-go" aria-hidden="true">
          <ChevronRightIcon />
        </span>
      </button>

      {/* The shared control owns the tablist pattern — roving tabindex, the
          arrow keys, aria-selected / aria-controls — which the hand-written
          strip only announced. Each tab carries an id and names its panel so
          the tabpanel below can point back at it. The class string is the
          strip's own, so the screen does not change. */}
      <Segmented<AccountTab>
        role="tablist"
        className="segmented acct-tabs"
        label="Account sections"
        value={tab}
        onChange={selectTab}
        options={TABS.map((t) => ({
          key: t.id,
          label: t.label,
          id: `acct-tab-${t.id}`,
          panelId: `acct-panel-${t.id}`,
        }))}
      />

      <div id={`acct-panel-${tab}`} role="tabpanel" aria-labelledby={`acct-tab-${tab}`}>
        {tab === "overview" && <OverviewPanel onOpenBadges={onOpenBadges} />}
        {tab === "stats" && (
          <StatsPanel
            token={token}
            onOpenGrowth={onOpenGrowth}
            onOpenSkills={onOpenSkills}
            onOpenPiece={(key) => {
              setHistoryFocus(key);
              setTab("history");
            }}
          />
        )}
        {tab === "history" && <HistoryPanel focusPiece={historyFocus} />}
      </div>
    </>
  );
}
