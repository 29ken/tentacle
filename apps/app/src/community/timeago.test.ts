import { describe, expect, it } from "vitest";
import { timeAgo } from "./timeago.ts";

const NOW = new Date("2026-06-12T12:00:00Z");

function at(secondsAgo: number): string {
  return new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
}

describe("timeAgo", () => {
  it("says 'just now' under 45s, including future skew", () => {
    expect(timeAgo(at(10), NOW)).toBe("just now");
    expect(timeAgo(at(-30), NOW)).toBe("just now"); // client/server clock skew
  });

  it("compacts minutes, hours, days, weeks", () => {
    expect(timeAgo(at(5 * 60), NOW)).toBe("5m");
    expect(timeAgo(at(3 * 3600), NOW)).toBe("3h");
    expect(timeAgo(at(2 * 86400), NOW)).toBe("2d");
    expect(timeAgo(at(20 * 86400), NOW)).toBe("2w");
  });

  it("falls back to a date for old posts and '' for garbage", () => {
    const old = timeAgo(at(60 * 86400), NOW);
    expect(old).not.toMatch(/^\d+[smhdw]$/); // locale date, not "8w"
    expect(timeAgo("not-a-date", NOW)).toBe("");
  });
});
