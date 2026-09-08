/**
 * The notification inbox's client state — the rows, and the number on the bell.
 *
 * One store, two consumers with very different appetites: HomeView only wants the
 * unread COUNT (cheap, polled), while NotificationsView wants the rows. Keeping
 * them together is what lets opening the inbox clear the badge instantly instead
 * of waiting for the next poll to notice.
 *
 * Signed out there is nothing to fetch and nothing to show, so every action is a
 * no-op without a token and `signedOut()` wipes the cache on sign-out — a
 * recycled device must never show the previous account's inbox.
 */
import { create } from "zustand";

import { community, type AppNotification } from "../api/community.ts";
import { isRenderable } from "./render.ts";

const PAGE = 50;

/** Don't re-poll the badge more often than this. The inbox is checked on every
 *  foreground and on every visit to Home, which without a floor would be a
 *  request per tab switch. */
export const UNREAD_POLL_MS = 60_000;

/** How many consecutive pages of rows this build cannot render the inbox will read
 *  through before it stops and shows the "Show older" button instead. A bound, not a
 *  judgement: it keeps one tap on the bell from turning into an unbounded run of
 *  requests if a newer server ever starts speaking mostly kinds we don't know. */
const MAX_BLIND_PAGES = 5;

/**
 * One page of rows this build can actually show, plus where to carry on from.
 *
 * The cursor is the oldest RAW id the server sent, NOT the oldest row that survived
 * `isRenderable`. Paging off the surviving rows is what made a newer server able to
 * hide an account's whole history: a page of kinds this build doesn't know filters to
 * nothing, so the cursor never moved and every "Show older" refetched the same fifty
 * rows for ever — and when that page was the FIRST one, the inbox showed "you're all
 * caught up" over an unread badge with no way to reach anything older at all. So the
 * cursor follows the server's rows and unrenderable pages are read straight through.
 */
async function renderablePage(
  token: string,
  from: number | null,
): Promise<{ items: AppNotification[]; unread: number; hasMore: boolean; cursor: number | null }> {
  const items: AppNotification[] = [];
  let cursor = from;
  let unread = 0;
  let hasMore = true;
  for (let read = 0; read < MAX_BLIND_PAGES && hasMore; read++) {
    const page = await community.notifications(token, {
      limit: PAGE,
      ...(cursor === null ? {} : { beforeId: cursor }),
    });
    unread = page.unread;
    // Judge "is there more" on what the SERVER sent, not on what survived the
    // renderable filter — a page of unknown kinds is still a full page.
    hasMore = page.notifications.length >= PAGE;
    const oldest = page.notifications[page.notifications.length - 1];
    if (oldest) cursor = oldest.id;
    items.push(...page.notifications.filter(isRenderable));
    if (items.length > 0) break;
  }
  return { items, unread, hasMore, cursor };
}

interface NotificationsState {
  items: AppNotification[];
  unread: number;
  loading: boolean;
  /** The last fetch's error, for the inbox to show. Badge polls fail silently. */
  error: string | null;
  /** True once a fetch has completed at least once (so the empty state doesn't
   *  flash before the first response). */
  loaded: boolean;
  /** False once a page came back short — there is nothing older to fetch. */
  hasMore: boolean;
  /** Where the next page starts: the oldest id the SERVER sent, renderable or not.
   *  Null before the first fetch. See renderablePage. */
  cursor: number | null;
  /** When the unread count was last refreshed (ms epoch, 0 = never). */
  lastPolled: number;

  refresh: (token: string) => Promise<void>;
  loadMore: (token: string) => Promise<void>;
  /** Refresh just the badge, at most once per UNREAD_POLL_MS (`force` overrides —
   *  used when a push arrives, which is proof something changed). */
  pollUnread: (token: string, force?: boolean) => Promise<void>;
  /** Mark everything read. Optimistic: the badge clears now, the server catches
   *  up — a failed call just means the next poll restores the true count. */
  markAllRead: (token: string) => Promise<void>;
  signedOut: () => void;
}

export const useNotifications = create<NotificationsState>((set, get) => ({
  items: [],
  unread: 0,
  loading: false,
  error: null,
  loaded: false,
  hasMore: true,
  cursor: null,
  lastPolled: 0,

  refresh: async (token) => {
    if (!token) return;
    set({ loading: true, error: null });
    try {
      const page = await renderablePage(token, null);
      set({
        items: page.items,
        unread: page.unread,
        loading: false,
        loaded: true,
        hasMore: page.hasMore,
        cursor: page.cursor,
        lastPolled: Date.now(),
      });
    } catch (err) {
      set({ loading: false, loaded: true, error: (err as Error).message });
    }
  },

  loadMore: async (token) => {
    // Gated on the CURSOR, not on how many rows are on screen: an inbox showing
    // nothing because this build could render nothing still has older rows to reach.
    const { cursor, hasMore, loading } = get();
    if (!token || !hasMore || loading || cursor === null) return;
    set({ loading: true });
    try {
      const page = await renderablePage(token, cursor);
      set({
        items: [...get().items, ...page.items],
        unread: page.unread,
        loading: false,
        hasMore: page.hasMore,
        cursor: page.cursor,
      });
    } catch (err) {
      set({ loading: false, error: (err as Error).message });
    }
  },

  pollUnread: async (token, force = false) => {
    if (!token) return;
    if (!force && Date.now() - get().lastPolled < UNREAD_POLL_MS) return;
    // Stamp BEFORE the request, not after: two tabs mounting at once would
    // otherwise both see a stale timestamp and both fire.
    set({ lastPolled: Date.now() });
    try {
      const { unread } = await community.unreadCount(token);
      set({ unread });
    } catch {
      /* the badge is not worth an error surface */
    }
  },

  markAllRead: async (token) => {
    if (!token || get().unread === 0) return;
    // Only the COUNT clears. The rows keep their `read: false` for this visit so
    // the "new" markers stay visible while you're reading them — they come back
    // read on the next fetch, which is when they stop being new.
    set({ unread: 0 });
    try {
      const { unread } = await community.markNotificationsRead(token);
      set({ unread });
    } catch {
      /* the next poll re-reads the truth */
    }
  },

  signedOut: () => {
    set({
      items: [],
      unread: 0,
      loading: false,
      error: null,
      loaded: false,
      hasMore: true,
      cursor: null,
      lastPolled: 0,
    });
  },
}));
