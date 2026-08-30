import { describe, expect, it } from "vitest";
import { filterBoard, matchesPlayer, mergeBoards, normalizeTerm, notOnBoard } from "./boardFilter.ts";

const board = [
  { username: "ben", display_name: "Ben Quartet" },
  { username: "anna.violin", display_name: "Anna K" },
  { username: "benny", display_name: "Benedict" },
  { username: "cleo", display_name: "Cleo" },
];

describe("normalizeTerm", () => {
  it("trims, drops a leading @, lower-cases", () => {
    expect(normalizeTerm("  @Anna ")).toBe("anna");
    expect(normalizeTerm("")).toBe("");
    expect(normalizeTerm("@")).toBe("");
  });
});

describe("matchesPlayer", () => {
  it("matches the handle or the display name, case-insensitively", () => {
    expect(matchesPlayer(board[1], "violin")).toBe(true);
    expect(matchesPlayer(board[1], "anna k")).toBe(true);
    expect(matchesPlayer(board[1], "ben")).toBe(false);
  });
  it("matches everyone on an empty term", () => {
    expect(matchesPlayer(board[3], "")).toBe(true);
  });
});

describe("filterBoard", () => {
  it("keeps each matching row's real rank", () => {
    expect(filterBoard(board, "ben").map((r) => [r.rank, r.entry.username])).toEqual([
      [1, "ben"],
      [3, "benny"],
    ]);
  });
  it("is the whole board, ranked, on an empty term", () => {
    expect(filterBoard(board, "").map((r) => r.rank)).toEqual([1, 2, 3, 4]);
  });
  it("is empty when nobody matches", () => {
    expect(filterBoard(board, "zed")).toEqual([]);
  });
});

describe("mergeBoards", () => {
  const orchestra = {
    enabled: true,
    entries: [
      { username: "ben", minutes: 45 },
      { username: "amy", minutes: 20 },
    ],
  };
  const studio = {
    enabled: true,
    entries: [
      { username: "amy", minutes: 20 }, // the same player, the same week
      { username: "zoe", minutes: 30 },
    ],
  };

  it("unions the boards, deduped by handle, ranked by minutes", () => {
    expect(mergeBoards([orchestra, studio]).entries.map((e) => e.username)).toEqual([
      "ben",
      "zoe",
      "amy",
    ]);
  });
  it("leaves out a class whose board is off, and is off only when all are", () => {
    const off = { enabled: false, entries: studio.entries };
    expect(mergeBoards([orchestra, off])).toEqual({ enabled: true, entries: orchestra.entries });
    expect(mergeBoards([off, { ...orchestra, enabled: false }])).toEqual({ enabled: false, entries: [] });
  });
  it("breaks a minutes tie by handle so the order is stable", () => {
    const tied = { enabled: true, entries: [{ username: "b", minutes: 5 }, { username: "a", minutes: 5 }] };
    expect(mergeBoards([tied]).entries.map((e) => e.username)).toEqual(["a", "b"]);
  });
});

describe("notOnBoard", () => {
  it("drops players already ranked, and the viewer", () => {
    const found = [
      { username: "ben", is_me: false },
      { username: "bea", is_me: false },
      { username: "me", is_me: true },
    ];
    expect(notOnBoard(found, board).map((u) => u.username)).toEqual(["bea"]);
  });
});
