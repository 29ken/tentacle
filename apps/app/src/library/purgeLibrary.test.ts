import { afterEach, describe, expect, it } from "vitest";
import { libraryKeysToPurge, purgeLocalLibrary } from "./purgeLibrary.ts";

describe("libraryKeysToPurge", () => {
  it("sweeps every library key", () => {
    const swept = libraryKeysToPurge([
      "tentacle.imports",
      "tentacle.downloads",
      "tentacle.pagecache.index",
      "tentacle.recordings.abc123",
      "tentacle.bookmarks.abc123",
      "tentacle.marks.abc123",
      "tentacle.pageplan.abc123",
      "tentacle.library.serverDocs.v1:ken",
      "tentacle.reader.session.v1",
    ]);
    expect(swept).toHaveLength(9);
  });

  it("sweeps the offline-downloads list", () => {
    // It was the one library store nothing swept, and the consequence went past a
    // stale list: the next student's Library showed the previous one's pinned
    // pieces as their own, and shelfSync's backfill filed them into the NEW
    // account's shelf and uploaded them, so they followed the wrong student home.
    expect(libraryKeysToPurge(["tentacle.downloads"])).toEqual(["tentacle.downloads"]);
  });

  it("spares a mark document the account never acknowledged", () => {
    // The sweep is justified by "the account has a copy and restores it on the next
    // sign-in". For a push that never landed that is simply untrue, and this used to be
    // the thing that destroyed the only copy — see annot/markPending.ts.
    const unsynced = (_owner: string | null, scoreId: string) => scoreId === "unsent";
    expect(
      libraryKeysToPurge(
        [
          "tentacle.imports",
          "tentacle.marks.unsent",
          "tentacle.marks.unsent::u:ken",
          "tentacle.marks.backedup::u:ken",
        ],
        unsynced,
      ),
    ).toEqual(["tentacle.imports", "tentacle.marks.backedup::u:ken"]);
  });

  it("leaves account-scoped and unrelated keys for accountScope to manage", () => {
    // These die with the account (SCOPED_BASES) or belong to other subsystems —
    // sweeping them here would double-delete or take out live device prefs.
    expect(
      libraryKeysToPurge([
        "tentacle.classparts.v1::u:ken",
        "tentacle.history.v1::u:ken",
        "tentacle.library.folders::u:ken",
        "tentacle.scope.v1",
        "tentacle.importsomething", // prefix near-miss: only the exact list key goes
        "tentacle.community.v1",
      ]),
    ).toEqual([]);
  });
});

describe("purgeLocalLibrary", () => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "caches");
  const before = (globalThis as { caches?: unknown }).caches;
  afterEach(() => {
    if (had) (globalThis as { caches?: unknown }).caches = before;
    else delete (globalThis as { caches?: unknown }).caches;
  });

  it("empties every Cache Storage bucket the library writes on the web tier", async () => {
    // The browser tier is the shared-device tier — a school Chromebook, a lab desktop — and it
    // is the only one that writes these at all (on iOS/Android the same stores go to the
    // Filesystem, which the rmdirs take). The page-image bucket was the one nothing swept:
    // pageStore banks a full-resolution JPEG of every page the reader walks, and its listing
    // enumerates the bucket rather than the purged index, so the previous student's music
    // stayed both readable from devtools and re-servable to the next student's reader.
    const deleted: string[] = [];
    (globalThis as { caches?: unknown }).caches = {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    };
    await purgeLocalLibrary();
    expect(deleted).toEqual(
      expect.arrayContaining([
        "tentacle-imports-v1",
        "tentacle-downloads-v1",
        "tentacle-covers-v1",
        "tentacle-pages-v1",
      ]),
    );
  });
});
