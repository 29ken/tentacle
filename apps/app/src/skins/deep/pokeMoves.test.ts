import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  CHEER_MOVE,
  MAX_NOTE_BURSTS,
  POKE_MOVES,
  nextPokeMove,
  noteBurst,
  pushBurst,
  type NoteBurst,
} from "./pokeMoves.ts";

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

  it("keeps the cheer out of the poke pool, but animated like one", () => {
    // The cheer answers the PLAYING; a random poke must never produce it.
    expect(POKE_MOVES.some((m) => m.id === CHEER_MOVE.id)).toBe(false);
    expect(CHEER_MOVE.ms).toBeGreaterThan(600);
    // Same class/keyframe contract as the pokes: the ms only holds the class
    // on, the animation itself must exist in deep.css.
    const css = readFileSync(new URL("../deep.css", import.meta.url), "utf8");
    for (const m of [...POKE_MOVES, CHEER_MOVE]) {
      expect(css).toContain(`@keyframes inky-${m.id}`);
      expect(css).toContain(`.poke-${m.id} .inky-swim`);
    }
  });

  it("stays in range for the first poke and for a stray roll", () => {
    expect(nextPokeMove(-1, 0)).toBe(0);
    expect(nextPokeMove(-1, 0.999)).toBe(POKE_MOVES.length - 1);
    expect(nextPokeMove(-1, 1)).toBe(POKE_MOVES.length - 1);
    expect(nextPokeMove(0, 1)).toBeLessThan(POKE_MOVES.length);
  });
});

describe("poke notes", () => {
  const spam = (n: number) => {
    let bursts: NoteBurst[] = [];
    for (let i = 1; i <= n; i++) bursts = pushBurst(bursts, i);
    return bursts;
  };

  it("adds a set per poke instead of replacing the one in the air", () => {
    const bursts = spam(4);
    expect(bursts.map((b) => b.id)).toEqual([1, 2, 3, 4]);
  });

  it("never stacks two sets on the same spot", () => {
    const bursts = spam(MAX_NOTE_BURSTS);
    const spots = new Set(bursts.map((b) => `${b.x}:${b.scale}`));
    expect(spots.size).toBe(bursts.length);
  });

  it("keeps every set within the hero's width", () => {
    for (let id = 1; id <= 50; id++) {
      const b = noteBurst(id);
      expect(Math.abs(b.x)).toBeLessThanOrEqual(40);
      expect(b.scale).toBeGreaterThan(0.6);
      expect(b.scale).toBeLessThan(1.4);
    }
  });

  it("drops the oldest once the water is full", () => {
    const bursts = spam(MAX_NOTE_BURSTS + 3);
    expect(bursts.length).toBe(MAX_NOTE_BURSTS);
    expect(bursts[0].id).toBe(4);
    expect(bursts[bursts.length - 1].id).toBe(MAX_NOTE_BURSTS + 3);
  });
});
