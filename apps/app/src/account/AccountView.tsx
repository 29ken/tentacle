import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { HistoryView } from "../history/HistoryView.tsx";
import { QuestsView } from "../quests/QuestsView.tsx";
import { PersonIcon } from "../ui/icons.tsx";

/**
 * Account — the player's personal hub: a profile header, the full gamification
 * view (streak, level, today's quests, badge cabinet) and practice history, with
 * a route into the community sign-in. Composes the existing QuestsView +
 * HistoryView so the motivation loop and the trends live in one tab.
 */
export function AccountView({ onSignIn }: { onSignIn: () => void }) {
  const xp = useGamification((s) => s.xp);
  const { level } = levelFromXp(xp);
  const user = useCommunityAuth((s) => s.user);
  const token = useCommunityAuth((s) => s.token);
  const signedIn = token != null && user != null;

  return (
    <>
      <div className="panel account-head">
        <span className="account-avatar" aria-hidden="true">
          <PersonIcon filled />
        </span>
        <div className="account-id">
          {signedIn ? (
            <>
              <strong>{user.display_name}</strong>
              <span className="post-handle mono">@{user.username}</span>
            </>
          ) : (
            <strong>Your profile</strong>
          )}
          <span className="hint" style={{ margin: 0 }}>
            Level {level} · {xp.toLocaleString()} XP
          </span>
        </div>
        {!signedIn && (
          <button className="tonal" onClick={onSignIn}>
            Sign in
          </button>
        )}
      </div>

      <QuestsView />
      <HistoryView />
    </>
  );
}
