import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountScope } from "./accountScope.ts";
import { readPersisted } from "./offlineCache.ts";
import {
  DEFAULT_TTL,
  cacheTick,
  clearCache,
  dropCache,
  dropCacheDeep,
  invalidatedSince,
  isFresh,
  persistKey,
  readCache,
  writeCache,
} from "./resourceCache.ts";

/**
 * Neither a clear nor a drop can cancel a request already made. A class list
 * requested under one account that came back after sign-out re-entered the
 * emptied store under its unscoped key, and the next account painted it; a disk
 * read racing a class's revocation hydrated the dropped roster straight back.
 * The hook asks these two before applying anything that was in flight.
 */
describe("a result that was in flight", () => {
  it("is refused after the cache was cleared for a sign-out", () => {
    const startedAt = cacheTick();
    clearCache();
    expect(invalidatedSince("community:classrooms", startedAt)).toBe(true);
  });

  it("is refused after its own subtree was dropped, and only its own", () => {
    const startedAt = cacheTick();
    dropCacheDeep("community:class:1");
    expect(invalidatedSince("community:class:1", startedAt)).toBe(true);
    expect(invalidatedSince("community:class:1:grades", startedAt)).toBe(true);
    // Class 12 is not under class 1, and the classrooms list is not either.
    expect(invalidatedSince("community:class:12", startedAt)).toBe(false);
    expect(invalidatedSince("community:classrooms", startedAt)).toBe(false);
  });

  it("is applied when nothing happened in between, or only before it started", () => {
    clearCache();
    dropCacheDeep("community:class:1");
    const startedAt = cacheTick();
    expect(invalidatedSince("community:classrooms", startedAt)).toBe(false);
    expect(invalidatedSince("community:class:1", startedAt)).toBe(false);
  });

  it("is asked about by the hook, on both the network and the disk path", async () => {
    // No component harness: the hook's two await points are read off the source.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL("./resourceCache.ts", import.meta.url)), "utf8")
      .replace(/\s*\n\s*/g, " ");
    const fetch = /const result = await fetcherRef\.current\(\);(.*?)writeCache\(key, result\);/.exec(src);
    expect(fetch?.[1]).toMatch(/if \(invalidatedSince\(key, startedAt\)\) return;/);
    const disk = /readPersisted<T>\(key\)\.then\(\(stored\) => \{(.*?)hydrate\(key, stored\.data, stored\.ts\);/.exec(src);
    expect(disk?.[1]).toMatch(/if \(invalidatedSince\(key, startedAt\)\) return;/);
  });
});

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

/**
 * The durable tier only matters if writes actually reach it — the in-memory Map
 * dies with the process, which is the whole bug. These cover the wiring;
 * offlineCache.test.ts covers the store itself.
 */
describe("durable write-through", () => {
  beforeEach(() => {
    installFakeCaches();
    accountScope.switchTo(null);
  });
  afterEach(() => {
    delete (globalThis as unknown as { caches?: unknown }).caches;
  });

  /** Minimal in-memory Cache Storage — see offlineCache.test.ts. */
  function installFakeCaches(): void {
    const entries = new Map<string, string>();
    const api = {
      put: (url: string, res: Response) =>
        res.text().then((body) => {
          entries.delete(url);
          entries.set(url, body);
        }),
      match: (url: string) =>
        Promise.resolve(entries.has(url) ? new Response(entries.get(url)) : undefined),
      keys: () => Promise.resolve([...entries.keys()].map((url) => ({ url }))),
      delete: (k: string | { url: string }) =>
        Promise.resolve(entries.delete(typeof k === "string" ? k : k.url)),
    };
    (globalThis as unknown as { caches: unknown }).caches = { open: () => Promise.resolve(api) };
  }

  /** writePersisted is fire-and-forget from writeCache; let its promise settle. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("mirrors a registered key to disk, and leaves unregistered ones alone", async () => {
    persistKey("t:durable");
    writeCache("t:durable", { name: "Orchestra" });
    writeCache("t:ephemeral", { name: "Feed" });
    await settle();

    expect(await readPersisted<{ name: string }>("t:durable")).toMatchObject({
      data: { name: "Orchestra" },
    });
    // The feed and profile caches carry base64 avatars and churn — persisting them
    // would burn disk for data nobody needs offline.
    expect(await readPersisted("t:ephemeral")).toBeNull();

    dropCache("t:durable");
    dropCache("t:ephemeral");
  });

  it("keeps the durable copy in step with an optimistic local edit", async () => {
    persistKey("t:edited");
    writeCache("t:edited", ["first"]);
    await settle();
    // What setData does: replace the payload, keep the original age.
    const age = readCache<string[]>("t:edited")!.ts;
    writeCache("t:edited", ["first", "second"]);
    await settle();

    const stored = await readPersisted<string[]>("t:edited");
    expect(stored?.data).toEqual(["first", "second"]);
    expect(stored?.ts).toBeGreaterThanOrEqual(age);
    dropCache("t:edited");
  });

  it("purges a whole class from both tiers when it is left or deleted", async () => {
    accountScope.switchTo("ken");
    for (const k of ["community:class:1", "community:class:1:grades", "community:class:12"]) {
      persistKey(k);
      writeCache(k, ["cached"]);
    }
    await settle();

    dropCacheDeep("community:class:1");
    // The durable half is fire-and-forget behind several reads and writes.
    for (let i = 0; i < 5; i++) await settle();

    // "Deleted for everyone, this can't be undone" has to be true of the disk too.
    expect(readCache("community:class:1")).toBeUndefined();
    expect(readCache("community:class:1:grades")).toBeUndefined();
    expect(await readPersisted("community:class:1")).toBeNull();
    expect(await readPersisted("community:class:1:grades")).toBeNull();
    // The class next to it is untouched.
    expect(readCache("community:class:12")).toBeDefined();
    expect(await readPersisted("community:class:12")).not.toBeNull();

    dropCacheDeep("community:class:12");
    accountScope.switchTo(null);
  });

  it("purges the durable copy on sign-out, not just the in-memory one", async () => {
    accountScope.switchTo("ken");
    persistKey("t:signout");
    writeCache("t:signout", ["a class"]);
    await settle();
    expect(await readPersisted("t:signout")).not.toBeNull();

    clearCache("ken"); // what useCommunityAuth.signOut calls
    await settle();

    expect(readCache("t:signout")).toBeUndefined();
    expect(await readPersisted("t:signout")).toBeNull();
    accountScope.switchTo(null);
  });
});
