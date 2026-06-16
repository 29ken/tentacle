import { describe, expect, it } from "vitest";
import { DEFAULT_TTL, dropCache, isFresh, readCache, writeCache } from "./resourceCache.ts";

describe("isFresh", () => {
  const now = 1_000_000;

  it("treats a missing entry as not fresh (forces a fetch)", () => {
    expect(isFresh(undefined, DEFAULT_TTL, now)).toBe(false);
  });

  it("keeps an entry fresh up to and including the TTL", () => {
    expect(isFresh({ ts: now }, DEFAULT_TTL, now)).toBe(true);
    expect(isFresh({ ts: now - DEFAULT_TTL }, DEFAULT_TTL, now)).toBe(true);
  });

  it("goes stale once older than the TTL (the 1-minute reopen rule)", () => {
    expect(isFresh({ ts: now - DEFAULT_TTL - 1 }, DEFAULT_TTL, now)).toBe(false);
  });

  it("uses a 1-minute default window", () => {
    expect(DEFAULT_TTL).toBe(60_000);
  });
});

describe("cache store", () => {
  it("round-trips data and clears it on drop", () => {
    writeCache("t:key", { hello: "world" });
    expect(readCache<{ hello: string }>("t:key")?.data).toEqual({ hello: "world" });
    dropCache("t:key");
    expect(readCache("t:key")).toBeUndefined();
  });

  it("stamps writes so freshness can be judged", () => {
    const before = Date.now();
    writeCache("t:ts", 1);
    const ts = readCache<number>("t:ts")!.ts;
    expect(ts).toBeGreaterThanOrEqual(before);
    dropCache("t:ts");
  });
});
