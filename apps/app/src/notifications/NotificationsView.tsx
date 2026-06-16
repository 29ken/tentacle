import { BellIcon } from "../ui/icons.tsx";

/**
 * Notifications inbox — the home for likes, comments, follows and practice
 * reminders. No server feed exists yet, so this shows a clean empty state; the
 * surface is in place for activity to land here as it comes online.
 */
export function NotificationsView() {
  return (
    <div className="panel">
      <div className="row">
        <strong>Notifications</strong>
      </div>
      <div className="notif-empty">
        <span className="notif-empty-icon" aria-hidden="true">
          <BellIcon />
        </span>
        <p className="hint" style={{ margin: 0 }}>
          You're all caught up. Likes, comments and follows from the community —
          plus practice reminders — will show up here.
        </p>
      </div>
    </div>
  );
}
