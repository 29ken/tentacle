import { describe, expect, it } from "vitest";
import { POKE_MOVES, nextPokeMove } from "./pokeMoves.ts";

describe("poke moves", () => {
  it("has a CSS-timed duration for every move", () => {
    expect(POKE_MOVES.length).toBe(5);
    for (const m of POKE_MOVES) {
      expect(m.id).toMatch(/^[a-z]+$/);
      expect(m.ms).toBeGreaterThan(600);
    }
  });

  it("never plays the same move twice in a row", () => {
    for (let prev = 0; prev < POKE_MOVES.length; prev++) {
      for (let r = 0; r < 100; r++) {
        expect(nextPokeMove(prev, r / 100)).not.toBe(prev);
      }
    }
  });

  it("can reach every other move from any move", () => {
    for (let prev = 0; prev < POKE_MOVES.length; prev++) {
      const seen = new Set<number>();
      for (let r = 0; r < 100; r++) seen.add(nextPokeMove(prev, r / 100));
      expect(seen.size).toBe(POKE_MOVES.length - 1);
    }
  });

  it("stays in range for the first poke and for a stray roll", () => {
    expect(nextPokeMove(-1, 0)).toBe(0);
    expect(nextPokeMove(-1, 0.999)).toBe(POKE_MOVES.length - 1);
    expect(nextPokeMove(-1, 1)).toBe(POKE_MOVES.length - 1);
    expect(nextPokeMove(0, 1)).toBeLessThan(POKE_MOVES.length);
  });
});
