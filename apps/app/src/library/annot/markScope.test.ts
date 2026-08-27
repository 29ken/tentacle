import { describe, expect, it } from "vitest";

import {
  MARK_KEY_PREFIX,
  markFileFor,
  markKeyFor,
  ownerFolder,
  parseMarkKey,
  scoreIdOfFile,
  scoreIdsOf,
} from "./markScope.ts";

describe("markKeyFor", () => {
  it("is the bare legacy key for the signed-out device — nothing existing has to move", () => {
    expect(markKeyFor(null, "abc")).toBe("tentacle.marks.abc");
  });

  it("suffixes an account the way every other scoped store does", () => {
    expect(markKeyFor("ken", "abc")).toBe("tentacle.marks.abc::u:ken");
  });

  it("keeps two accounts, and the anonymous device, apart on the SAME score", () => {
    // The whole point: scoreId is a content hash, so every student who imports the same
    // etude shares it. The owner is what stops them sharing the markings.
    const keys = new Set([markKeyFor(null, "abc"), markKeyFor("a", "abc"), markKeyFor("b", "abc")]);
    expect(keys.size).toBe(3);
  });
});

describe("parseMarkKey", () => {
  it("round-trips both forms", () => {
    expect(parseMarkKey(markKeyFor(null, "abc"))).toEqual({ scoreId: "abc", owner: null });
    expect(parseMarkKey(markKeyFor("ken", "abc"))).toEqual({ scoreId: "abc", owner: "ken" });
  });

  it("is null for keys that are not marks — including the scoping flag beside them", () => {
    expect(parseMarkKey("tentacle.history.v1")).toBeNull();
    expect(parseMarkKey("tentacle.markscope.v1")).toBeNull();
    expect(parseMarkKey(MARK_KEY_PREFIX)).toBeNull(); // the prefix alone names no score
  });
});

describe("scoreIdsOf", () => {
  const all = [
    markKeyFor(null, "s1"),
    markKeyFor("a", "s1"),
    markKeyFor("a", "s2"),
    markKeyFor("b", "s1"),
    "tentacle.imports",
  ];

  it("lists only the owner's scores", () => {
    expect(scoreIdsOf(all, "a").sort()).toEqual(["s1", "s2"]);
    expect(scoreIdsOf(all, "b")).toEqual(["s1"]);
  });

  it("treats the bare keys as the anonymous device's, not everyone's", () => {
    expect(scoreIdsOf(all, null)).toEqual(["s1"]);
  });
});

describe("markFileFor", () => {
  it("keeps the anonymous file at its legacy path", () => {
    expect(markFileFor(null, "abc")).toBe("tentacle-marks/abc.json");
  });

  it("files an account under u/<name>, beside — never among — the legacy files", () => {
    expect(ownerFolder("ken")).toBe("tentacle-marks/u/ken");
    expect(markFileFor("ken", "abc")).toBe("tentacle-marks/u/ken/abc.json");
  });
});

describe("scoreIdOfFile", () => {
  it("reads the score id off a document file and nothing else", () => {
    expect(scoreIdOfFile("abc.json")).toBe("abc");
    expect(scoreIdOfFile("u")).toBeNull();
    expect(scoreIdOfFile(".json")).toBeNull();
  });
});
