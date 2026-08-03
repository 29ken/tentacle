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
  lastPolled: 0,

  refresh: async (token) => {
    if (!token) return;
    set({ loading: true, error: null });
    try {
      const page = await community.notifications(token, { limit: PAGE });
      const items = page.notifications.filter(isRenderable);
      set({
        items,
        unread: page.unread,
        loading: false,
        loaded: true,
        // Judge "is there more" on what the SERVER sent, not on what survived the
        // renderable filter — a page of unknown kinds is still a full page.
        hasMore: page.notifications.length >= PAGE,
        lastPolled: Date.now(),
      });
    } catch (err) {
      set({ loading: false, loaded: true, error: (err as Error).message });
    }
  },

  loadMore: async (token) => {
    const { items, hasMore, loading } = get();
    if (!token || !hasMore || loading || items.length === 0) return;
    const oldest = items[items.length - 1];
    set({ loading: true });
    try {
      const page = await community.notifications(token, {
        limit: PAGE,
        beforeId: oldest.id,
      });
      set({
        items: [...get().items, ...page.notifications.filter(isRenderable)],
        unread: page.unread,
        loading: false,
        hasMore: page.notifications.length >= PAGE,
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
      lastPolled: 0,
    });
  },
}));
