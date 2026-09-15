/**
 * How a post's comment thread grows as pages arrive.
 *
 * The server hands back the newest `limit` comments, oldest first, and walks
 * further back from a `before_id`. It never says whether older rows exist, so the
 * only signal the client has is a full page: fewer than `limit` means the thread
 * is complete, exactly `limit` means there may be more (and one extra tap that
 * comes back empty settles it). Pure, so the paging can be pinned without a DOM.
 */
import type { PostComment } from "../api/community.ts";

export interface Thread {
  comments: PostComment[];
  /** Whether a "show earlier" control should be offered. */
  more: boolean;
}

/** The first page of a thread. */
export function threadFromPage(page: PostComment[], limit: number): Thread {
  return { comments: page, more: page.length >= limit };
}

/** An older page arriving in front of what is already shown. Ids the thread
 *  already holds are dropped, so a comment that moved pages under us (one deleted
 *  between requests) never renders twice. */
export function prependEarlier(thread: Thread, older: PostComment[], limit: number): Thread {
  const have = new Set(thread.comments.map((c) => c.id));
  const fresh = older.filter((c) => !have.has(c.id));
  return { comments: [...fresh, ...thread.comments], more: older.length >= limit };
}

/** The id to page back from: the oldest comment on screen. */
export function earliestId(thread: Thread): number | undefined {
  return thread.comments[0]?.id;
}
