import { describe, expect, it } from "vitest";
import { poseFor } from "./InkyHero.tsx";

const FACE = "face-on.webp";

describe("turning Inky", () => {
  it("faces you at zero, with nothing to blend and no tint", () => {
    const p = poseFor(0, FACE);
    expect(p.a.src).toBe(FACE);
    expect(p.a.turned).toBe(false);
    expect(p.t).toBe(0);
  });

  it("blends between the two frames either side of an angle", () => {
    // 0° and 20° are neighbours: halfway is half of each
    const p = poseFor(10, FACE);
    expect(p.a.src).toBe(FACE);
    expect(p.b.turned).toBe(true);
    expect(p.t).toBeCloseTo(0.5);
    // and the blend runs the whole way, never jumping
    expect(poseFor(1, FACE).t).toBeLessThan(0.1);
    expect(poseFor(19, FACE).t).toBeGreaterThan(0.9);
  });

  it("mirrors for the other flank, so a swipe works both ways", () => {
    const right = poseFor(70, FACE);
    const left = poseFor(-70, FACE);
    expect(left.a.src).toBe(right.a.src); // the same art…
    expect(left.a.flip).toBe(true); // …seen from the other side
    expect(right.a.flip).toBe(false);
  });

  it("shows the back at 180 and never mirrors it (it is symmetric)", () => {
    const back = poseFor(180, FACE);
    expect(back.a.turned).toBe(true);
    expect(back.a.flip).toBe(false);
    expect(poseFor(-180, FACE).a.flip).toBe(false);
  });

  it("wraps past a full turn instead of running off the end", () => {
    expect(poseFor(360, FACE).a.src).toBe(FACE); // all the way round = facing you
    expect(poseFor(370, FACE).a.src).toBe(poseFor(10, FACE).a.src);
    expect(poseFor(200, FACE).a.turned).toBe(true);
  });

  it("never returns a blend factor outside its two frames", () => {
    for (let deg = -400; deg <= 400; deg += 7) {
      const p = poseFor(deg, FACE);
      expect(p.t).toBeGreaterThanOrEqual(0);
      expect(p.t).toBeLessThanOrEqual(1);
      expect(p.a.src).toBeTruthy();
      expect(p.b.src).toBeTruthy();
    }
  });
});
