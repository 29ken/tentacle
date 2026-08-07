import { describe, expect, it } from "vitest";
import { BLEND_MAX_GAP, poseFor } from "./InkyHero.tsx";

const FACE = "face-on.webp";

describe("turning Inky", () => {
  it("faces you at zero, with nothing to blend and no tint", () => {
    const p = poseFor(0, FACE);
    expect(p.a.src).toBe(FACE);
    expect(p.a.turned).toBe(false);
    expect(p.t).toBe(0);
  });

  it("cross-fades only where the frames are close enough to be honest", () => {
    // 0°–20° are 20° apart: near enough that a blend reads as one turn
    const near = poseFor(10, FACE);
    expect(near.gap).toBeLessThanOrEqual(BLEND_MAX_GAP);
    expect(near.a.src).toBe(FACE);
    expect(near.b.turned).toBe(true);
    expect(near.t).toBeCloseTo(0.5);
  });

  it("cuts rather than blending across a wide gap (a blend would ghost him)", () => {
    // 20°–70° is a 50° gap; blending those doubles his face
    const wide = poseFor(45, FACE);
    expect(wide.gap).toBeGreaterThan(BLEND_MAX_GAP);
    expect(wide.t).toBe(0);
    expect(wide.a.src).toBe(wide.b.src); // one frame, drawn once, sharp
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
