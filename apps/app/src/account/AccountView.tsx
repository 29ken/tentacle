import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { HistoryView } from "../history/HistoryView.tsx";
import { QuestsView } from "../quests/QuestsView.tsx";
import { GearIcon, PersonIcon } from "../ui/icons.tsx";

/**
 * Account — the player's personal hub: a profile header, the full gamification
 * view (streak, level, today's quests, badge cabinet) and practice history, with
 * a route into Settings. Composes the existing QuestsView + HistoryView so the
 * motivation loop and the trends live in one tab.
 */
export function AccountView({ onOpenSettings }: { onOpenSettings: () => void }) {
  const xp = useGamification((s) => s.xp);
  const { level } = levelFromXp(xp);

  return (
    <>
      <div className="panel account-head">
        <span className="account-avatar" aria-hidden="true">
          <PersonIcon filled />
        </span>
        <div className="account-id">
          <strong>Your profile</strong>
          <span className="hint" style={{ margin: 0 }}>
            Level {level} · {xp.toLocaleString()} XP
          </span>
        </div>
        <button className="corner-btn" aria-label="Settings" onClick={onOpenSettings}>
          <GearIcon />
        </button>
      </div>

      <QuestsView />
      <HistoryView />
    </>
  );
}
