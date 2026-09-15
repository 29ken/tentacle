import { useEffect } from "react";

import { BellIcon } from "../ui/icons.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Avatar } from "../community/CommunityView.tsx";
import { timeAgo } from "../community/timeago.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useTf } from "../i18n.ts";
import { useNotifications } from "./useNotifications.ts";
import { notificationText, notificationTarget, type NotificationTarget } from "./render.ts";
import type { AppNotification } from "../api/community.ts";

/**
 * Notifications inbox — likes, comments, follows, and everything a classroom
 * raises (homework posted, a join request, a take turned in).
 *
 * Opening the inbox IS reading it: the rows are marked read on mount, which is
 * what clears the bell's badge. The rows that were unread stay visually marked
 * for the rest of the visit (the store flips `read` locally but the dot is drawn
 * from the fetched value), so you can still see what was new.
 *
 * Signed out there is no server-side inbox to show — the practice reminders are
 * OS notifications, not rows — so it says so instead of showing an empty list
 * that would never fill.
 */
export function NotificationsView({ onOpen }: { onOpen?: (target: NotificationTarget) => void }) {
  const token = useCommunityAuth((s) => s.token);
  const { items, loading, loaded, error, hasMore, refresh, loadMore, markAllRead } =
    useNotifications();

  useEffect(() => {
    if (!token) return;
    void refresh(token).then(() => markAllRead(token));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (!token) {
    return (
      <div className="panel">
        <div className="row">
          <strong>Notifications</strong>
        </div>
        <EmptyState icon={<BellIcon />}>
          Sign in to see likes, comments, follows and anything your teacher posts.
          Practice reminders arrive as phone notifications either way — turn them on
          in Settings.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="row">
        <strong>Notifications</strong>
      </div>

      {error && items.length === 0 && <p className="hint">{error}</p>}

      {/* "All caught up" only when the server really has nothing older. With rows
          still to come it would be a lie — an inbox of kinds this build can't render
          filters to nothing while the badge above it counts them. */}
      {loaded && items.length === 0 && !error && !hasMore && (
        <EmptyState icon={<BellIcon />}>
          You're all caught up. Likes, comments and follows from the community — plus
          anything your classes post — will show up here.
        </EmptyState>
      )}

      {items.length > 0 && (
        <ul className="notif-list">
          {items.map((n) => (
            <NotificationRow key={n.id} n={n} onOpen={onOpen} />
          ))}
        </ul>
      )}

      {/* Offered on `hasMore` alone. Requiring a visible row meant a first page this
          build could not render left no way back to the notifications underneath it. */}
      {hasMore && loaded && (
        <button className="text-btn" disabled={loading} onClick={() => void loadMore(token)}>
          {loading ? "Loading…" : "Show older"}
        </button>
      )}
    </div>
  );
}

function NotificationRow({
  n,
  onOpen,
}: {
  n: AppNotification;
  onOpen?: (target: NotificationTarget) => void;
}) {
  // The headline is built here with a name spliced in, so the DOM translator can
  // never match it; useTf() is what re-renders the row when the language changes
  // or the locale's dictionary finishes loading.
  const { title, detail } = notificationText(n, useTf());
  const target = notificationTarget(n);
  const name = n.actor?.display_name || n.actor?.username || "?";

  const inner = (
    <>
      <Avatar name={name} size={36} url={n.actor?.avatar} />
      <span className="notif-body">
        <span className="notif-title">{title}</span>
        {detail && <span className="notif-detail">{detail}</span>}
      </span>
      <span className="notif-when">{timeAgo(n.created_at)}</span>
    </>
  );

  return (
    <li className={`notif-row${n.read ? "" : " unread"}`}>
      {target && onOpen ? (
        <button className="notif-hit" onClick={() => onOpen(target)}>
          {inner}
        </button>
      ) : (
        // Nothing to open — a plain row, not a button that leads nowhere.
        <span className="notif-hit">{inner}</span>
      )}
    </li>
  );
}
