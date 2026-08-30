import { describe, expect, it } from "vitest";
import { filterBoard, matchesPlayer, normalizeTerm, notOnBoard } from "./boardFilter.ts";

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
