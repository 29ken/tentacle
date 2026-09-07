/**
 * The inbox store. The behaviours worth pinning are the ones that are easy to get
 * subtly wrong: the badge poll's rate floor, what "mark read" does to the rows,
 * and that signing out leaves nothing of the previous account behind.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppNotification, NotificationPage } from "../api/community.ts";

const notifications = vi.fn(async (..._args: unknown[]) => ({
  notifications: [] as AppNotification[],
  unread: 0,
}) as NotificationPage);
const unreadCount = vi.fn(async (..._args: unknown[]) => ({ unread: 0 }));
const markNotificationsRead = vi.fn(async (..._args: unknown[]) => ({ unread: 0 }));

vi.mock("../api/community.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/community.ts")>();
  return { ...real, community: { notifications, unreadCount, markNotificationsRead } };
});

const { useNotifications, UNREAD_POLL_MS } = await import("./useNotifications.ts");

const TOKEN = "tok";

function row(over: Partial<AppNotification> = {}): AppNotification {
  return {
    id: 1,
    kind: "follow",
    actor: { username: "anna", display_name: "Anna K", instrument: "", avatar: "" },
    ref: "",
    meta: {},
    created_at: "2026-08-01T10:00:00Z",
    read: false,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useNotifications.getState().signedOut();
  notifications.mockResolvedValue({ notifications: [], unread: 0 });
  unreadCount.mockResolvedValue({ unread: 0 });
  markNotificationsRead.mockResolvedValue({ unread: 0 });
});

describe("refresh", () => {
  it("keeps the rows it can render and drops the ones it can't", async () => {
    notifications.mockResolvedValue({
      notifications: [row({ id: 2 }), row({ id: 3, kind: "who_knows" as never })],
      unread: 2,
    });
    await useNotifications.getState().refresh(TOKEN);
    const s = useNotifications.getState();
    expect(s.items.map((n) => n.id)).toEqual([2]);
    // The count is the SERVER's, not a count of surviving rows — a badge that
    // disagreed with what the server thinks is unread would never clear.
    expect(s.unread).toBe(2);
    expect(s.loaded).toBe(true);
  });

  it("surfaces a failure instead of pretending the inbox is empty", async () => {
    notifications.mockRejectedValue(new Error("offline"));
    await useNotifications.getState().refresh(TOKEN);
    expect(useNotifications.getState().error).toBe("offline");
    expect(useNotifications.getState().loaded).toBe(true);
  });

  it("does nothing without a token", async () => {
    await useNotifications.getState().refresh("");
    expect(notifications).not.toHaveBeenCalled();
  });
});

describe("pollUnread", () => {
  it("won't re-poll inside the rate floor, but `force` gets through", async () => {
    unreadCount.mockResolvedValue({ unread: 3 });
    await useNotifications.getState().pollUnread(TOKEN);
    expect(useNotifications.getState().unread).toBe(3);

    await useNotifications.getState().pollUnread(TOKEN);
    expect(unreadCount).toHaveBeenCalledTimes(1);

    await useNotifications.getState().pollUnread(TOKEN, true);
    expect(unreadCount).toHaveBeenCalledTimes(2);
  });

  it("polls again once the floor has passed", async () => {
    await useNotifications.getState().pollUnread(TOKEN);
    useNotifications.setState({ lastPolled: Date.now() - UNREAD_POLL_MS - 1 });
    await useNotifications.getState().pollUnread(TOKEN);
    expect(unreadCount).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when the poll fails", async () => {
    useNotifications.setState({ unread: 4 });
    unreadCount.mockRejectedValue(new Error("offline"));
    await useNotifications.getState().pollUnread(TOKEN, true);
    expect(useNotifications.getState().error).toBeNull();
    expect(useNotifications.getState().unread).toBe(4); // last known count stands
  });
});

describe("markAllRead", () => {
  it("clears the badge but leaves the rows marked new for this visit", async () => {
    notifications.mockResolvedValue({ notifications: [row({ id: 2 })], unread: 1 });
    await useNotifications.getState().refresh(TOKEN);

    await useNotifications.getState().markAllRead(TOKEN);
    expect(useNotifications.getState().unread).toBe(0);
    expect(useNotifications.getState().items[0].read).toBe(false);
    expect(markNotificationsRead).toHaveBeenCalledWith(TOKEN);
  });

  it("doesn't call the server when there is nothing unread", async () => {
    await useNotifications.getState().markAllRead(TOKEN);
    expect(markNotificationsRead).not.toHaveBeenCalled();
  });

  it("still clears the badge if the server call fails", async () => {
    useNotifications.setState({ unread: 2 });
    markNotificationsRead.mockRejectedValue(new Error("offline"));
    await useNotifications.getState().markAllRead(TOKEN);
    expect(useNotifications.getState().unread).toBe(0);
  });
});

describe("loadMore", () => {
  it("pages backwards from the oldest row it holds", async () => {
    notifications.mockResolvedValue({ notifications: [row({ id: 9 }), row({ id: 4 })], unread: 0 });
    await useNotifications.getState().refresh(TOKEN);
    // A short first page means there is nothing older — don't ask.
    expect(useNotifications.getState().hasMore).toBe(false);
    await useNotifications.getState().loadMore(TOKEN);
    expect(notifications).toHaveBeenCalledTimes(1);

    useNotifications.setState({ hasMore: true });
    notifications.mockResolvedValue({ notifications: [row({ id: 2 })], unread: 0 });
    await useNotifications.getState().loadMore(TOKEN);
    expect(notifications).toHaveBeenLastCalledWith(TOKEN, { limit: 50, beforeId: 4 });
    expect(useNotifications.getState().items.map((n) => n.id)).toEqual([9, 4, 2]);
  });

  it("pages past rows this build cannot render instead of asking for them again", async () => {
    // A newer server's kind, fifty of them, sitting on top of the notifications the
    // student actually needs. Paging off the last RENDERABLE row left the cursor
    // parked and "Show older" refetched the identical page for ever.
    const unknown = Array.from({ length: 50 }, (_, i) =>
      row({ id: 500 - i, kind: "who_knows" as never }),
    );
    notifications.mockResolvedValueOnce({ notifications: unknown, unread: 50 });
    notifications.mockResolvedValueOnce({ notifications: [row({ id: 300 })], unread: 50 });
    await useNotifications.getState().refresh(TOKEN);

    // The second page was read through automatically, so the inbox is not empty.
    expect(useNotifications.getState().items.map((n) => n.id)).toEqual([300]);
    expect(notifications).toHaveBeenNthCalledWith(2, TOKEN, { limit: 50, beforeId: 451 });
  });

  it("carries on from the server's oldest row when nothing on a later page renders", async () => {
    notifications.mockResolvedValueOnce({ notifications: [row({ id: 9 })], unread: 1 });
    await useNotifications.getState().refresh(TOKEN);
    useNotifications.setState({ hasMore: true });

    // A page that filters to nothing must still move the cursor on, or the next tap
    // asks for the same rows.
    notifications.mockResolvedValueOnce({
      notifications: [row({ id: 8, kind: "who_knows" as never })],
      unread: 1,
    });
    await useNotifications.getState().loadMore(TOKEN);
    expect(useNotifications.getState().cursor).toBe(8);

    useNotifications.setState({ hasMore: true });
    notifications.mockResolvedValueOnce({ notifications: [row({ id: 7 })], unread: 1 });
    await useNotifications.getState().loadMore(TOKEN);
    expect(notifications).toHaveBeenLastCalledWith(TOKEN, { limit: 50, beforeId: 8 });
    expect(useNotifications.getState().items.map((n) => n.id)).toEqual([9, 7]);
  });

  it("still has somewhere to page from when the first page renders nothing at all", async () => {
    // The bound stops the skip-ahead; what must NOT happen is the inbox forgetting
    // where it got to, which is what left the older rows permanently unreachable.
    const unknown = (from: number) =>
      Array.from({ length: 50 }, (_, i) => row({ id: from - i, kind: "who_knows" as never }));
    notifications.mockImplementation(async (_t: unknown, opts: unknown) => {
      const before = (opts as { beforeId?: number }).beforeId ?? 1000;
      return { notifications: unknown(before - 1), unread: 250 };
    });
    await useNotifications.getState().refresh(TOKEN);

    const s = useNotifications.getState();
    expect(s.items).toEqual([]);
    expect(s.hasMore).toBe(true); // so the view still offers "Show older"
    expect(s.cursor).not.toBeNull();
    const calls = notifications.mock.calls.length;
    await useNotifications.getState().loadMore(TOKEN);
    expect(notifications.mock.calls.length).toBeGreaterThan(calls);
  });
});

describe("signedOut", () => {
  it("leaves nothing of the previous account behind", async () => {
    notifications.mockResolvedValue({ notifications: [row({ id: 2 })], unread: 5 });
    await useNotifications.getState().refresh(TOKEN);

    useNotifications.getState().signedOut();
    const s = useNotifications.getState();
    expect(s.items).toEqual([]);
    expect(s.unread).toBe(0);
    expect(s.loaded).toBe(false);
    expect(s.lastPolled).toBe(0);
  });
});
