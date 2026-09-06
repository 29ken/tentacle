import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountScope } from "./accountScope.ts";
import {
  clearPersisted,
  deletePersistedDeep,
  readPersisted,
  writePersisted,
} from "./offlineCache.ts";

/**
 * A minimal in-memory stand-in for the Cache Storage API — enough of it for the
 * web tier: put/match by URL, keys() in insertion order, delete. The node test
 * runner has no `caches`, and without this every call is a documented no-op, so
 * the account-scoping rules below would pass vacuously.
 */
function installFakeCaches(): Map<string, Map<string, string>> {
  const buckets = new Map<string, Map<string, string>>();
  const cacheFor = (name: string) => {
    let entries = buckets.get(name);
    if (!entries) {
      entries = new Map<string, string>();
      buckets.set(name, entries);
    }
    const api = {
      put: (url: string, res: Response) =>
        res.text().then((body) => {
          entries!.delete(url); // re-insert so key order tracks recency
          entries!.set(url, body);
        }),
      match: (url: string) =>
        Promise.resolve(entries!.has(url) ? new Response(entries!.get(url)) : undefined),
      keys: () => Promise.resolve([...entries!.keys()].map((url) => ({ url }))),
      delete: (k: string | { url: string }) =>
        Promise.resolve(entries!.delete(typeof k === "string" ? k : k.url)),
    };
    return api;
  };
  (globalThis as unknown as { caches: unknown }).caches = {
    open: (name: string) => Promise.resolve(cacheFor(name)),
  };
  return buckets;
}

/** The bucket offlineCache writes to, for tests that need to corrupt an entry. */
interface TestCache {
  put(url: string, res: Response): Promise<void>;
  keys(): Promise<{ url: string }[]>;
}
function openTestCache(): Promise<TestCache> {
  return (
    globalThis as unknown as { caches: { open: (n: string) => Promise<TestCache> } }
  ).caches.open("tentacle-resource-v1");
}

describe("offlineCache", () => {
  beforeEach(() => {
    installFakeCaches();
    accountScope.switchTo(null);
  });

  afterEach(() => {
    delete (globalThis as unknown as { caches?: unknown }).caches;
  });

  it("round-trips a payload with the age it was fetched at", async () => {
    await writePersisted("community:class:7", { name: "Orchestra" }, 1_700_000_000_000);
    const got = await readPersisted<{ name: string }>("community:class:7");
    expect(got).toEqual({ data: { name: "Orchestra" }, ts: 1_700_000_000_000 });
  });

  it("misses for a key that was never written", async () => {
    expect(await readPersisted("community:class:404")).toBeNull();
  });

  it("keeps each account's copy to itself", async () => {
    accountScope.switchTo("teacher");
    await writePersisted("community:classrooms", [{ id: 1, code: "7KQ4MP" }], 1);

    // The next person on a shared device must not find the teacher's class list
    // — join codes and all — sitting in the cache.
    accountScope.switchTo("student");
    expect(await readPersisted("community:classrooms")).toBeNull();

    accountScope.switchTo("teacher");
    expect(await readPersisted("community:classrooms")).not.toBeNull();
  });

  it("keeps a signed-in account's copy apart from the signed-out one", async () => {
    await writePersisted("community:classrooms", ["anon"], 1);
    accountScope.switchTo("ken");
    expect(await readPersisted("community:classrooms")).toBeNull();
  });

  it("purges only the named account on sign-out", async () => {
    accountScope.switchTo("a");
    await writePersisted("k", "a's", 1);
    accountScope.switchTo("b");
    await writePersisted("k", "b's", 1);

    await clearPersisted("a");

    expect(await readPersisted("k")).toEqual({ data: "b's", ts: 1 }); // still b
    accountScope.switchTo("a");
    expect(await readPersisted("k")).toBeNull();
  });

  it("purges every account when given no owner", async () => {
    accountScope.switchTo("a");
    await writePersisted("k", "a's", 1);
    accountScope.switchTo("b");
    await writePersisted("k", "b's", 1);

    await clearPersisted();

    expect(await readPersisted("k")).toBeNull();
    accountScope.switchTo("a");
    expect(await readPersisted("k")).toBeNull();
  });

  it.each([
    ["truncated JSON", '{"data":'],
    ["no timestamp", '{"data":{"name":"Orchestra"}}'],
    ["no payload", '{"ts":1}'],
    ["not an object", '"just a string"'],
  ])("rejects a %s entry rather than painting half a class", async (_label, raw) => {
    // Write a good entry so we know the URL, then corrupt it in place.
    await writePersisted("bad", { ok: true }, 1);
    const cache = await openTestCache();
    const [{ url }] = await cache.keys();
    await cache.put(url, new Response(raw));

    expect(await readPersisted("bad")).toBeNull();
  });

  it("forgets a class and everything nested under it, and nothing else", async () => {
    await writePersisted("community:class:1", { roster: ["amy"] }, 1);
    await writePersisted("community:class:1:grades", { rows: [] }, 1);
    await writePersisted("community:class:12", { roster: ["bo"] }, 1);

    // What leaving or deleting a class owes the device: the roster, the join
    // code, the gradebook and the feedback threads all go with it.
    await deletePersistedDeep("community:class:1");

    expect(await readPersisted("community:class:1")).toBeNull();
    expect(await readPersisted("community:class:1:grades")).toBeNull();
    // …and the ':' boundary holds — class 1 doesn't take class 12 with it.
    expect(await readPersisted("community:class:12")).not.toBeNull();
  });

  it("survives a platform with no Cache Storage at all", async () => {
    delete (globalThis as unknown as { caches?: unknown }).caches;
    await expect(writePersisted("k", 1, 1)).resolves.toBeUndefined();
    expect(await readPersisted("k")).toBeNull();
    await expect(clearPersisted()).resolves.toBeUndefined();
  });
});
