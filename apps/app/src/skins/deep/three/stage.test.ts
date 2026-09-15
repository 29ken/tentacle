/**
 * A WebGL context that goes away mid-reveal.
 *
 * createStage itself needs a real canvas and GL, so what is pinned here is the
 * part that does not: the watcher that turns the canvas's loss event into the
 * owner's callback — and, since there is no render harness, that the stage,
 * both scenes and both mounts are actually wired to it. Without that wiring
 * three quietly turns render() into a no-op and the tunnel goes black while
 * the DOM fallback stays hidden; nothing else in the app would notice.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { watchContextLoss } from "./stage.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("watchContextLoss", () => {
  it("reports a loss the browser inflicts", () => {
    const canvas = new EventTarget();
    const onLost = vi.fn();
    watchContextLoss(canvas, onLost);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("stays quiet about the loss dispose() forces", () => {
    // forceContextLoss() fires the very same event, synchronously, on the way
    // out — a fallback that appeared during teardown would flash over the next
    // scene of the reveal.
    const canvas = new EventTarget();
    const onLost = vi.fn();
    const unwatch = watchContextLoss(canvas, onLost);
    unwatch();
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(onLost).not.toHaveBeenCalled();
  });
});

describe("a context lost mid-reveal reaches the DOM fallback", () => {
  it("is watched by the stage, and disarmed before its own forced loss", () => {
    const stage = read("./stage.ts");
    expect(stage).toMatch(/watchContextLoss\(canvas,/);
    expect(stage).toMatch(/opts\.onLost\?\.\(\)/);
    // The disarm has to come BEFORE forceContextLoss(), or dispose() reports
    // itself as a loss.
    expect(stage.indexOf("unwatchLoss()")).toBeGreaterThan(-1);
    expect(stage.indexOf("unwatchLoss()")).toBeLessThan(stage.indexOf("renderer.forceContextLoss()"));
  });

  it("is passed through by both scenes", () => {
    expect(read("./gateScene.ts")).toMatch(/onLost: opts\.onLost/);
    expect(read("./orbScene.ts")).toMatch(/onLost: opts\.onLost/);
  });

  it("makes both mounts drop the scene and show the CSS gate", () => {
    // Told once that the scene was up, HatcheryRun hides its rays, pillar and
    // signature for the rest of the reveal; only a second onReady(false) brings
    // them back.
    const gate = read("../Gate3D.tsx");
    expect(gate).toMatch(/onLost: \(\) => \{[^}]*setOk\(false\)[^}]*ready\.current\(false\)/s);
    const approach = read("../Approach.tsx");
    expect(approach).toMatch(/onLost: \(\) => \{[^}]*setOk\(false\)/s);
  });
});
