import { describe, expect, it } from "vitest";
import { libraryKeysToPurge } from "./purgeLibrary.ts";

describe("libraryKeysToPurge", () => {
  it("sweeps every library key", () => {
    const swept = libraryKeysToPurge([
      "tentacle.imports",
      "tentacle.pagecache.index",
      "tentacle.recordings.abc123",
      "tentacle.bookmarks.abc123",
      "tentacle.marks.abc123",
    ]);
    expect(swept).toHaveLength(5);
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
