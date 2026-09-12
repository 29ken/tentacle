import { afterEach, describe, expect, it } from "vitest";
import {
  NOTICE_TTL_MS,
  NOTICE_TTL_WITH_ACTION_MS,
  clearNotices,
  dismissNotice,
  notify,
  peekNotices,
} from "./notices.ts";

afterEach(() => clearNotices());

describe("notify", () => {
  it("stacks notices and dismisses by id", () => {
    const a = notify({ text: "One" });
    const b = notify({ text: "Two" });
    expect(a).not.toBe(b);
    expect(peekNotices().map((n) => n.text)).toEqual(["One", "Two"]);
    dismissNotice(a);
    expect(peekNotices().map((n) => n.text)).toEqual(["Two"]);
    dismissNotice(999); // unknown id: a no-op, not a throw
    expect(peekNotices()).toHaveLength(1);
  });

  it("gives a notice with an action longer to live, and honours an explicit lifetime", () => {
    notify({ text: "Saved" });
    notify({ text: "Couldn't import that file.", action: { label: "Retry", run: () => {} } });
    notify({ text: "Stays", ttlMs: null });
    const [plain, withAction, sticky] = peekNotices();
    expect(plain.ttlMs).toBe(NOTICE_TTL_MS);
    expect(withAction.ttlMs).toBe(NOTICE_TTL_WITH_ACTION_MS);
    expect(NOTICE_TTL_WITH_ACTION_MS).toBeGreaterThan(NOTICE_TTL_MS);
    expect(sticky.ttlMs).toBeNull();
  });

  it("replaces an earlier notice with the same key instead of stacking it", () => {
    notify({ text: "Syncing…", key: "sync" });
    notify({ text: "Elsewhere" });
    notify({ text: "Synced", key: "sync" });
    expect(peekNotices().map((n) => n.text)).toEqual(["Elsewhere", "Synced"]);
  });
});
