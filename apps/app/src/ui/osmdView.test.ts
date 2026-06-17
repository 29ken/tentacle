import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultZoom, renderProgressively } from "./osmdView.ts";

describe("defaultZoom", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("falls back to the desktop zoom when there is no window (SSR/tests)", () => {
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the desktop zoom on wide viewports", () => {
    vi.stubGlobal("window", { innerWidth: 1024 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the smaller phone zoom on narrow viewports", () => {
    vi.stubGlobal("window", { innerWidth: 390 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.35);
    expect(defaultZoom(0.6, 0.45)).toBe(0.45);
  });
});

/** Minimal stand-in for OSMD: records the render() calls and the
 * drawUpToMeasureNumber each setOptions() asked for. */
function fakeOsmd(measures: number) {
  const setOptions: number[] = [];
  let render = 0;
  return {
    Sheet: { SourceMeasures: new Array(measures) },
    render: () => {
      render++;
    },
    setOptions: (o: { drawUpToMeasureNumber?: number }) => {
      if (o.drawUpToMeasureNumber !== undefined) setOptions.push(o.drawUpToMeasureNumber);
    },
    get renderCount() {
      return render;
    },
    windows: setOptions,
  };
}

describe("renderProgressively", () => {
  it("renders a small score in a single pass with no measure windowing", async () => {
    const osmd = fakeOsmd(12); // below the chunking threshold
    await renderProgressively(osmd as never).done;
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows).toEqual([]); // never clipped to a window
  });

  it("draws a large score in widening windows, then the whole score", async () => {
    const osmd = fakeOsmd(100);
    const chunks: number[] = [];
    await renderProgressively(osmd as never, () => chunks.push(osmd.renderCount)).done;
    // Windows double (8,16,32,64) until they exceed the measure count, then one
    // final full pass — five renders in all, one onChunk per intermediate window.
    expect(osmd.renderCount).toBe(5);
    expect(chunks.length).toBe(4);
    expect(osmd.windows.slice(0, 4)).toEqual([8, 16, 32, 64]);
    // The last thing it sets is "draw everything" so a later zoom/resize render
    // isn't clipped to a partial window.
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("stops rendering further windows once cancelled and restores draw-all", async () => {
    const osmd = fakeOsmd(100);
    const handle = renderProgressively(osmd as never, () => handle.cancel());
    await handle.done;
    // Only the first window drew; cancel during its onChunk halted the rest.
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows[0]).toBe(8);
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });
});
