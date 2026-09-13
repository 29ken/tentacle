import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  layoutKey,
  parseRecordings,
  recordingsKey,
  serializeRecordings,
  useRecordings,
  type Recording,
  type RecordingStorage,
} from "./recordings.ts";

/** A storage that lives in a Map, so these run with no DOM. Mirrors bookmarks.test. */
const fakeStorage = (seed: Record<string, string> = {}) => {
  const map = new Map(Object.entries(seed));
  const storage: RecordingStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
  return { storage, map };
};

const rec = (over: Partial<Recording> = {}): Recording => ({
  id: "r1",
  title: "Take 1",
  createdAt: 1000,
  durationS: 42,
  mime: "audio/mp4",
  page: 3,
  imported: false,
  ...over,
});

beforeEach(() => useRecordings.setState({ scoreId: null, list: [] }));

describe("parseRecordings", () => {
  it("reads a stored list, newest first", () => {
    const raw = serializeRecordings([
      rec({ id: "a", createdAt: 100 }),
      rec({ id: "b", createdAt: 300 }),
      rec({ id: "c", createdAt: 200 }),
    ]);
    expect(parseRecordings(raw).map((r) => r.id)).toEqual(["b", "c", "a"]);
  });

  it("is empty for absent or corrupt storage", () => {
    expect(parseRecordings(null)).toEqual([]);
    expect(parseRecordings("")).toEqual([]);
    expect(parseRecordings("{ not json")).toEqual([]);
    expect(parseRecordings('{"not":"an array"}')).toEqual([]);
  });

  it("drops entries with no usable id — they could never play", () => {
    const raw = JSON.stringify([{ title: "orphan" }, rec({ id: "" }), rec({ id: "keep" })]);
    expect(parseRecordings(raw).map((r) => r.id)).toEqual(["keep"]);
  });

  it("defaults missing fields rather than dropping a take from an older shape", () => {
    const raw = JSON.stringify([{ id: "x" }]);
    const [r] = parseRecordings(raw);
    expect(r).toMatchObject({
      id: "x",
      title: "Recording",
      createdAt: 0,
      durationS: 0,
      mime: "",
      page: 0,
      imported: false,
    });
  });

  it("sanitizes a nonsense duration / page", () => {
    const raw = JSON.stringify([rec({ durationS: -5, page: 2.5 })]);
    const [r] = parseRecordings(raw);
    expect(r.durationS).toBe(0);
    expect(r.page).toBe(0); // non-integer page is treated as unknown
  });
});

describe("the store", () => {
  it("adds a take, newest first, and writes through", async () => {
    const { storage, map } = fakeStorage();
    useRecordings.getState().open("hashA", storage);

    await useRecordings.getState().add(new Blob(["one"]), meta("Take 1"), storage);
    await useRecordings.getState().add(new Blob(["two"]), meta("Take 2"), storage);

    const titles = useRecordings.getState().list.map((r) => r.title);
    expect(titles).toEqual(["Take 2", "Take 1"]);
    expect(parseRecordings(map.get(recordingsKey("hashA")) ?? null).map((r) => r.title)).toEqual([
      "Take 2",
      "Take 1",
    ]);
  });

  it("forgets remembered pages when the layout re-flows, keeping the takes", async () => {
    // An engraved score re-paginates (a size preset, a page-turn edit), so a stored page stops
    // meaning anything. The take survives; only its now-wrong jump target goes.
    const { storage, map } = fakeStorage();
    useRecordings.getState().open("scoreA", storage);
    await useRecordings.getState().add(new Blob(["x"]), meta("Take 1"), storage);
    await useRecordings.getState().add(new Blob(["y"]), meta("Take 2"), storage);
    expect(useRecordings.getState().list.every((r) => r.page === 1)).toBe(true);

    useRecordings.getState().clearPages(storage);

    const list = useRecordings.getState().list;
    expect(list.map((r) => r.title)).toEqual(["Take 2", "Take 1"]); // takes intact, order intact
    expect(list.every((r) => r.page === 0)).toBe(true); // 0 = the panel shows no jump chip
    // …and it is written through, so a reopen does not resurrect the stale pages.
    expect(parseRecordings(map.get(recordingsKey("scoreA")) ?? null).every((r) => r.page === 0)).toBe(
      true,
    );
  });

  it("does not write when no take remembers a page", async () => {
    const { storage, map } = fakeStorage();
    useRecordings.getState().open("scoreB", storage);
    await useRecordings.getState().add(new Blob(["x"]), { ...meta("Take 1"), page: 0 }, storage);
    const before = map.get(recordingsKey("scoreB"));
    const listBefore = useRecordings.getState().list;

    useRecordings.getState().clearPages(storage);

    expect(map.get(recordingsKey("scoreB"))).toBe(before);
    expect(useRecordings.getState().list).toBe(listBefore); // same reference: no needless render
  });

  it("restores a score's takes on reopen — the whole point", async () => {
    const { storage } = fakeStorage();
    useRecordings.getState().open("hashA", storage);
    await useRecordings.getState().add(new Blob(["x"]), meta("Solo"), storage);

    useRecordings.setState({ scoreId: null, list: [] }); // reader closed
    useRecordings.getState().open("hashA", storage);
    expect(useRecordings.getState().list.map((r) => r.title)).toEqual(["Solo"]);
  });

  it("keeps documents separate", async () => {
    const { storage } = fakeStorage();
    useRecordings.getState().open("A", storage);
    await useRecordings.getState().add(new Blob(["x"]), meta("a-take"), storage);

    useRecordings.getState().open("B", storage);
    expect(useRecordings.getState().list).toEqual([]);
    await useRecordings.getState().add(new Blob(["y"]), meta("b-take"), storage);

    useRecordings.getState().open("A", storage);
    expect(useRecordings.getState().list.map((r) => r.title)).toEqual(["a-take"]);
  });

  it("renames a take, ignoring a blank name", async () => {
    const { storage } = fakeStorage();
    useRecordings.getState().open("A", storage);
    const added = await useRecordings.getState().add(new Blob(["x"]), meta("old"), storage);
    const id = added!.id;

    useRecordings.getState().rename(id, "   ", storage); // ignored
    expect(useRecordings.getState().list[0].title).toBe("old");

    useRecordings.getState().rename(id, "  new name  ", storage); // trimmed
    expect(useRecordings.getState().list[0].title).toBe("new name");
  });

  it("removes a take and writes through", async () => {
    const { storage, map } = fakeStorage();
    useRecordings.getState().open("A", storage);
    const added = await useRecordings.getState().add(new Blob(["x"]), meta("gone"), storage);

    await useRecordings.getState().remove(added!.id, storage);
    expect(useRecordings.getState().list).toEqual([]);
    expect(parseRecordings(map.get(recordingsKey("A")) ?? null)).toEqual([]);
  });

  it("ignores add before any document is open", async () => {
    const { storage } = fakeStorage();
    const r = await useRecordings.getState().add(new Blob(["x"]), meta("nope"), storage);
    expect(r).toBeNull();
    expect(useRecordings.getState().list).toEqual([]);
  });
});

const meta = (title: string): Omit<Recording, "id" | "createdAt"> => ({
  title,
  durationS: 12,
  mime: "audio/mp4",
  page: 1,
  imported: false,
});

/**
 * A take's page is forgotten when the PAGINATION changes, and the pagination is a function of
 * the size preset, the reader and the page-turn edits. The page count is its output, and it
 * is reported more than once while one open settles: the engraver draws a window of measures
 * first and the rest after. Keyed on the count, the reader forgot every take's page on every
 * open of a multi-page piece.
 */
describe("layoutKey (what a remembered page is measured against)", () => {
  it("changes with the inputs of the pagination", () => {
    expect(layoutKey("m", false, "")).not.toBe(layoutKey("l", false, ""));
    expect(layoutKey("m", false, "")).not.toBe(layoutKey("m", true, ""));
    expect(layoutKey("m", false, "")).not.toBe(layoutKey("m", false, "3,7"));
  });

  it("is the same key however many pages the engraver has drawn so far", () => {
    // A partial render (3 pages), then the full one (6): one open, one key.
    const partial = layoutKey("m", false, "");
    const full = layoutKey("m", false, "");
    expect(partial).toBe(full);
    // The reader must build its key from this and nothing else — held by its source, since
    // a React component cannot be rendered here.
    const src = readFileSync(new URL("./FullscreenScore.tsx", import.meta.url), "utf8");
    const effect = src.slice(src.indexOf("const layoutKeyRef"), src.indexOf("layoutKeyRef.current = key"));
    expect(effect).toMatch(/const key = layoutKey\(/);
    expect(effect).not.toMatch(/pageInfo\.count[^;]*\$\{|\$\{pageInfo\.count\}/);
  });
});
