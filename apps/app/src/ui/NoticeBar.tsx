import { useEffect } from "react";
import { dismissNotice, useNotices, type Notice } from "./notices.ts";

/**
 * Renders the notice queue (ui/notices.ts): a stack of one-line bars pinned under
 * the top safe area, newest last. Mounted once at the app root, outside <App/>, so
 * a page-turn transition never unmounts one mid-read. Tap the bar to dismiss it;
 * the action button runs its callback and dismisses.
 *
 * No live-region role here: a bar mounts with its text already inside, and a
 * region that appears filled is the change a screen reader does not reliably
 * speak. notify() announces through ui/announcer.ts instead; a role on the bar
 * as well would have the readers that DO announce insertions say it twice.
 */
export function NoticeBar() {
  const notices = useNotices();
  if (!notices.length) return null;
  return (
    <div className="notice-stack" role="region" aria-label="Notices">
      {notices.map((n) => (
        <NoticeRow key={n.id} notice={n} />
      ))}
    </div>
  );
}

function NoticeRow({ notice }: { notice: Notice }) {
  useEffect(() => {
    if (notice.ttlMs === null) return;
    const id = window.setTimeout(() => dismissNotice(notice.id), notice.ttlMs);
    return () => window.clearTimeout(id);
  }, [notice.id, notice.ttlMs]);
  return (
    <div className="notice-bar">
      <button type="button" className="notice-text" onClick={() => dismissNotice(notice.id)}>
        {notice.text}
      </button>
      {notice.action && (
        <button
          type="button"
          className="notice-action"
          onClick={() => {
            dismissNotice(notice.id);
            notice.action!.run();
          }}
        >
          {notice.action.label}
        </button>
      )}
    </div>
  );
}
