import { describe, expect, it } from "vitest";
import { libraryKeysToPurge } from "./purgeLibrary.ts";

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
