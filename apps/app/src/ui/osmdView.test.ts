import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPageMargins,
  defaultZoom,
  fitZoomFor,
  hideCursor,
  placeCursorAtBeat,
  renderProgressively,
  type RenderProgress,
} from "./osmdView.ts";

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

/** OSMD's default cursor: a green translucent highlight BOX that scrolls the container
 * itself (follow). What every viewer here is deliberately not using. */
const OSMD_DEFAULT_CURSOR = [{ type: 0, color: "#33e02f", alpha: 0.5, follow: true }];
/** A thin blue LINE that leaves the scrolling to us — what the reader configures. */
const OUR_CURSOR = [{ type: 1, color: "#2563eb", alpha: 1, follow: false }];

/** Minimal stand-in for OSMD: records the render() calls and the drawUpToMeasureNumber each
 * setOptions() asked for — and reproduces setOptions' booby trap, that an omitted
 * cursorsOptions RESETS the cursor to OSMD's default instead of leaving it alone. */
function fakeOsmd(measures: number) {
  const setOptions: number[] = [];
  let render = 0;
  const osmd = {
    Sheet: { SourceMeasures: new Array(measures) },
    cursorsOptions: OSMD_DEFAULT_CURSOR as unknown,
    render: () => {
      render++;
    },
    setOptions: (o: { drawUpToMeasureNumber?: number; cursorsOptions?: unknown }) => {
      if (o.drawUpToMeasureNumber !== undefined) setOptions.push(o.drawUpToMeasureNumber);
      osmd.cursorsOptions = o.cursorsOptions ?? OSMD_DEFAULT_CURSOR; // OSMD really does this
    },
    get renderCount() {
      return render;
    },
    windows: setOptions,
  };
  return osmd;
}

/** A stand-in scroll container whose SVG grows `pxPerRender` taller per render(),
 * so the fill pass can decide "the viewport is covered" the way it does on-device.
 * Height is read live from the fake OSMD's render count the two share. */
function fakeViewport(renderCount: () => number, clientHeight: number, pxPerRender: number) {
  const svg = () => ({ getBoundingClientRect: () => ({ height: renderCount() * pxPerRender }) });
  return {
    clientHeight,
    querySelector: (sel: string) => (sel === "svg" ? svg() : null),
    querySelectorAll: (sel: string) => (sel === "svg" ? [svg()] : []),
  } as unknown as HTMLElement;
}

/** The paginated reader's scroll container: OSMD lays the frozen A4 pages out as ONE
 * <svg> PER PAGE, each about a viewport tall at the reading fit, and every render() here
 * closes one more page. The first svg alone never grows. */
function fakePagedViewport(renderCount: () => number, clientHeight: number) {
  const page = () => ({ getBoundingClientRect: () => ({ height: clientHeight }) });
  return {
    clientHeight,
    querySelector: (sel: string) => (sel === "svg" ? page() : null),
    querySelectorAll: (sel: string) =>
      sel === "svg" ? Array.from({ length: renderCount() }, page) : [],
  } as unknown as HTMLElement;
}

/** ScoreView's wrap on an instant reopen: OSMD's host holds the pages drawn so far, and
 * BESIDE it sits the snapshot layer — the previous visit's cached full render, every page
 * svg of it, painted before the fill pass starts and kept until `done`. `querySelectorAll`
 * on the wrap finds both; on the host, only OSMD's own. */
function fakeReopenWrap(renderCount: () => number, clientHeight: number, snapshotPages: number) {
  const page = () => ({ getBoundingClientRect: () => ({ height: clientHeight }) });
  const hostEl = {
    querySelectorAll: (sel: string) =>
      sel === "svg" ? Array.from({ length: renderCount() }, page) : [],
  } as unknown as HTMLElement;
  const viewportEl = {
    clientHeight,
    querySelectorAll: (sel: string) =>
      sel === "svg"
        ? [...Array.from({ length: renderCount() }, page), ...Array.from({ length: snapshotPages }, page)]
        : [],
  } as unknown as HTMLElement;
  return { hostEl, viewportEl };
}

// Live-stage auto-fit math. The win this guards: a short one-octave scale is a single
// wide-but-short line, so it must fill the WIDTH (and stay one readable line) rather
// than be blown up until OSMD wraps it into cramped multi-line just to fill the tall
// section. fitZoomFor returns the next zoom to try (only ever enlarges), or null when
// the sheet already fills the section / would have to shrink.
describe("fitZoomFor (live-stage auto-fit)", () => {
  const MIN = 0.25;
  const MAX = 4.0;
  // A typical phone live-stage: ~366px usable wide, ~560px tall.
  const AW = 366;
  const AH = 560;

  it("a short one-octave scale fills the WIDTH, not the height (no clumping)", () => {
    // One line: wide-ish, short. Width is the limiting dimension.
    const z = fitZoomFor(0.35, 200, 60, AW, AH, MIN, MAX);
    expect(z).not.toBeNull();
    // Width ratio ≈ 366*0.94/200 = 1.72; height ratio ≈ 560*0.94/60 = 8.77.
    // Must follow the width (small) ratio, NOT the height one (which clumps).
    expect(z!).toBeCloseTo(0.35 * ((AW * 0.94) / 200), 1);
    expect(z!).toBeLessThan(0.35 * 4); // nowhere near the height-driven blow-up
  });

  it("keeps a one-line scale just under the width (margin) so it doesn't wrap", () => {
    const zoom = 0.5;
    const z = fitZoomFor(zoom, 180, 70, AW, AH, MIN, MAX)!;
    const projectedW = 180 * (z / zoom); // where the line lands after the zoom
    expect(projectedW).toBeLessThanOrEqual(AW);
    expect(projectedW).toBeGreaterThan(AW * 0.85);
  });

  it("tall content is bounded by HEIGHT when width has room", () => {
    // Narrow but tall (already several systems): height limits.
    const z = fitZoomFor(1, 100, 400, AW, AH, MIN, MAX);
    expect(z!).toBeCloseTo(1 * ((AH * 0.94) / 400), 1); // follow height, not width (3.44x)
  });

  it("returns null once one dimension already fills the section", () => {
    expect(fitZoomFor(1, 355, 200, AW, AH, MIN, MAX)).toBeNull(); // width essentially full
    expect(fitZoomFor(1, 120, 540, AW, AH, MIN, MAX)).toBeNull(); // height essentially full
  });

  it("never SHRINKS — a long score that already overflows keeps its zoom (scrolls)", () => {
    expect(fitZoomFor(1, 800, 1200, AW, AH, MIN, MAX)).toBeNull();
    expect(fitZoomFor(1, 400, 60, AW, AH, MIN, MAX)).toBeNull(); // width already over
  });

  it("a tiny fragment clamps to the auto-fit ceiling, not beyond", () => {
    expect(fitZoomFor(1, 10, 10, AW, AH, MIN, MAX)).toBe(MAX);
  });

  it("ignores a step too small to matter (converged)", () => {
    expect(fitZoomFor(1, AW * 0.94 - 1, 100, AW, AH, MIN, MAX)).toBeNull();
  });

  it("guards degenerate inputs (zero / negative) with null", () => {
    expect(fitZoomFor(1, 0, 100, AW, AH, MIN, MAX)).toBeNull();
    expect(fitZoomFor(1, 100, 0, AW, AH, MIN, MAX)).toBeNull();
    expect(fitZoomFor(1, 100, 100, 0, AH, MIN, MAX)).toBeNull();
    expect(fitZoomFor(1, 100, 100, AW, -5, MIN, MAX)).toBeNull();
  });
});

describe("applyPageMargins", () => {
  it("sets the top margin COMPACT MODE reads — PageTopMargin alone is ignored", () => {
    // The whole point. Every viewer runs drawingParameters:"compact", and OSMD's layout is
    //   y = rules.CompactMode ? rules.PageTopMarginNarrow : rules.PageTopMargin
    // so setting the obvious-looking field does nothing and the first staff stays flush
    // with the page edge — clipping the tempo text, measure number and anything above it.
    // If someone deletes the "duplicate" Narrow line, the top starts getting cut again.
    const osmd = {
      EngravingRules: { PageTopMargin: 0, PageTopMarginNarrow: 0, PageBottomMargin: 0 },
    };
    applyPageMargins(osmd as never);
    const r = osmd.EngravingRules;
    expect(r.PageTopMarginNarrow).toBeGreaterThan(0);
    expect(r.PageTopMarginNarrow).toBe(r.PageTopMargin);
    expect(r.PageBottomMargin).toBeGreaterThan(0);
  });

  it("survives an OSMD build that has no EngravingRules", () => {
    expect(() => applyPageMargins({} as never)).not.toThrow();
  });
});

describe("renderProgressively", () => {
  it("renders a small score in a single pass with no measure windowing", async () => {
    const osmd = fakeOsmd(12); // below the chunking threshold
    await renderProgressively(osmd as never).complete;
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows).toEqual([]); // never clipped to a window
  });

  it("draws the whole score by the time `complete` resolves", async () => {
    const osmd = fakeOsmd(100); // no viewportEl → can't measure fill, runs to the cap
    const chunks: number[] = [];
    await renderProgressively(osmd as never, { onChunk: () => chunks.push(osmd.renderCount) })
      .complete;
    // Phase 1 doubles (8,16,32,64) until it passes the measure count, then phase 2
    // draws the whole score in one pass — five renders, an onChunk after each.
    expect(osmd.renderCount).toBe(5);
    expect(chunks.length).toBe(5);
    expect(osmd.windows.slice(0, 4)).toEqual([8, 16, 32, 64]);
    // The last thing it sets is "draw everything" so a later zoom/resize render
    // isn't clipped to a partial window.
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("content first: drops the spinner once the viewport is filled, before the full draw", async () => {
    const osmd = fakeOsmd(200);
    // clientHeight 100 → fill target 250px; +200px of SVG per render means the
    // second window (height 400) already covers it, so the fill pass stops at two.
    const viewportEl = fakeViewport(() => osmd.renderCount, 100, 200);
    const prog = renderProgressively(osmd as never, { viewportEl });
    await prog.done;
    expect(osmd.renderCount).toBe(2); // only the viewport was drawn when the spinner lifts
    await prog.complete;
    expect(osmd.renderCount).toBe(3); // then one background pass finished the score
    expect(osmd.windows.slice(0, 2)).toEqual([8, 16]);
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("counts every page of a paginated render toward the fill, not just the first", async () => {
    // Under the readers' frozen pagination each page is its own <svg> and no taller than
    // the viewport, so a measurement of the first svg alone could never reach 2.5
    // screens: the fill pass walked 8→16→32→64→128 (five renders ≈ the whole score)
    // before the cover lifted, then drew the whole score once more. Three pages of one
    // screen each is 3 screens — past the 2.5 target — so the cover lifts after the
    // third window.
    const osmd = fakeOsmd(200);
    const viewportEl = fakePagedViewport(() => osmd.renderCount, 100);
    const prog = renderProgressively(osmd as never, { viewportEl });
    await prog.done;
    expect(osmd.renderCount).toBe(3);
    expect(osmd.windows.slice(0, 3)).toEqual([8, 16, 32]);
    await prog.complete;
    expect(osmd.renderCount).toBe(4); // one background pass finishes the score
  });

  it("measures only the pages OSMD drew, not the instant-reopen snapshot beside them", async () => {
    // On a reopen ScoreView paints the cached full render into a sibling of the host
    // before this pass runs and clears it only after `done`. Summing every svg under
    // the WRAP counted those pages as drawn: a 40-page snapshot cleared 2.5 screens at
    // the very first 8-measure window, the fill stopped there, the snapshot was
    // dropped, and the reader showed eight measures and blank pages for the whole of
    // the blocking whole-score pass. Under the host the count is what this pass laid
    // out, so the cover lifts after the third window exactly as on a cold open.
    const osmd = fakeOsmd(200);
    const { hostEl, viewportEl } = fakeReopenWrap(() => osmd.renderCount, 100, 40);
    const prog = renderProgressively(osmd as never, { viewportEl, hostEl });
    await prog.done;
    expect(osmd.renderCount).toBe(3);
    expect(osmd.windows.slice(0, 3)).toEqual([8, 16, 32]);
    await prog.complete;
    expect(osmd.renderCount).toBe(4);
  });

  it("hands the bar a target + ETA for the blocking whole-score pass", async () => {
    const osmd = fakeOsmd(200);
    const viewportEl = fakeViewport(() => osmd.renderCount, 100, 200);
    const seen: RenderProgress[] = [];
    await renderProgressively(osmd as never, { viewportEl, onProgress: (p) => seen.push(p) })
      .complete;

    const values = seen.map((p) => p.value);
    expect(values).toEqual([...values].sort((a, b) => a - b)); // monotonic — never rewinds
    expect(seen.at(-1)).toEqual({ value: 1 }); // only the finished score reports 1

    // The last fill window is the bar's last chance to hear anything: what follows is one
    // synchronous whole-score render, during which nothing can report and nothing repaints.
    // So it must say where the bar is going (1) and roughly how long it has to get there.
    const handoff = seen.at(-2)!;
    expect(handoff.value).toBeLessThan(1);
    expect(handoff.next).toBe(1);
    expect(handoff.etaMs).toBeGreaterThan(0);
  });

  it("keeps the caller's cursor — every setOptions silently resets it to OSMD's default", async () => {
    // The reader wants a thin blue LINE it scrolls itself. OSMD's setOptions restores its
    // green highlight box (follow:true) whenever a call omits cursorsOptions — and every
    // window we draw is such a call, so one render used to be enough to lose it. The reader
    // then drew a green box that scrolled the page from under the auto-page-turn logic.
    const osmd = fakeOsmd(100);
    osmd.cursorsOptions = OUR_CURSOR;
    await renderProgressively(osmd as never).complete;
    expect(osmd.cursorsOptions).toEqual(OUR_CURSOR);
  });

  it("stops rendering further windows once cancelled and restores draw-all", async () => {
    const osmd = fakeOsmd(100);
    const handle = renderProgressively(osmd as never, { onChunk: () => handle.cancel() });
    await handle.complete;
    // Only the first window drew; cancel during its onChunk halted the rest.
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows[0]).toBe(8);
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });
});

/**
 * Minimal stand-in for OSMD's cursor, its iterator and the source sheet the entry
 * positions are read from. The iterator steps through the score's entries and — like
 * OSMD — can only ever be advanced to the first entry at or AFTER a timestamp, which is
 * what the placement's floor exists to work around. Timestamps are in WHOLE notes, so a
 * quarter-note beat is `RealValue * 4`. Counts what each placement costs in DOM work.
 *
 * `sheet: false` is an OSMD that will not give up its measures (an older build): the
 * floor then has nothing to work with and placement falls back to the round-up walk.
 */
function fakeCursor(entryBeats: number[], { sheet = true }: { sheet?: boolean } = {}) {
  const el = {
    style: {} as Record<string, string>,
    isConnected: true,
    scrollIntoView: () => {
      state.scrolls++;
    },
  };
  const state = {
    index: 0,
    updates: 0,
    shows: 0,
    resets: 0,
    scrolls: 0,
    cursorElement: el as unknown as HTMLElement,
  };
  /** A fresh walk, as `manager.getIterator()` hands OSMD's cursor on every `reset()` — the
   *  identity matters: anything holding the OLD one is left on an abandoned walk. */
  const makeIterator = () => ({
    get EndReached() {
      return state.index >= entryBeats.length;
    },
    get currentTimeStamp() {
      return { RealValue: entryBeats[Math.min(state.index, entryBeats.length - 1)] / 4 };
    },
    moveToNext: () => {
      state.index++;
    },
  });
  let iterator = makeIterator();
  const cursor = {
    get Iterator() {
      return iterator;
    },
    reset: () => {
      state.resets++;
      state.index = 0;
      iterator = makeIterator();
    },
    update: () => {
      state.updates++;
    },
    show: () => {
      state.shows++;
    },
    hide: () => {},
    get cursorElement() {
      return state.cursorElement;
    },
  };
  // One measure holding every entry, the way OSMD hangs vertical staff-entry containers
  // off a source measure (each knowing its own absolute timestamp).
  const Sheet = {
    SourceMeasures: [
      {
        VerticalSourceStaffEntryContainers: entryBeats.map((b) => ({
          getAbsoluteTimestamp: () => ({ RealValue: b / 4 }),
        })),
      },
    ],
  };
  /**
   * The second cursor OSMD builds from `CURSOR_OPTIONS` — the bar wash. It owns no walk of its
   * own: the placement hands it the line's iterator and re-draws it, which is what these fields
   * record. Its element is separate, so the z-order fix can be checked.
   */
  const washEl = { style: {} as Record<string, string>, isConnected: true };
  const wash = {
    iterator: null as unknown,
    shows: 0,
    hides: 0,
    show() {
      wash.shows++;
    },
    hide() {
      wash.hides++;
    },
    cursorElement: washEl as unknown as HTMLElement,
  };
  /** The quarter-note beat of the entry the line is standing on. */
  const at = () => entryBeats[Math.min(state.index, entryBeats.length - 1)];
  const osmd = sheet ? { cursor, Sheet, cursors: [cursor, wash] } : { cursor };
  return { osmd: osmd as never, state, at, el, wash, washEl };
}

describe("placeCursorAtBeat", () => {
  /** A half note at beat 0 TIED into a quarter at beat 2, then a fresh note at 3. The
   *  sounding note is one merged 0–3 note in the timeline, so onset-driven callers can
   *  only ever name beat 0 — the score still has an entry at 2, and that is the tie's
   *  far notehead the line has to reach. */
  const TIED = [0, 2, 3];

  it("walks onto the far side of a tie as the beat keeps counting", () => {
    const { osmd, state, at } = fakeCursor(TIED);

    placeCursorAtBeat(osmd, 0, false);
    expect(at()).toBe(0);
    placeCursorAtBeat(osmd, 1.5, false); // still inside the tie's first half
    expect(at()).toBe(0);

    placeCursorAtBeat(osmd, 2.02, false); // the tie sustains INTO its second notehead
    expect(at()).toBe(2);
    expect(state.updates).toBe(2); // and the line was actually re-drawn there

    placeCursorAtBeat(osmd, 3.1, false);
    expect(at()).toBe(3);
  });

  it("costs no DOM work while the beat runs between two entries", () => {
    const { osmd, state } = fakeCursor(TIED);
    for (let b = 0; b < 1.9; b += 0.03) placeCursorAtBeat(osmd, b, true); // ~30 Hz playback
    expect(state.updates).toBe(1); // one entry, one draw — not one per tick
    expect(state.scrolls).toBe(1); // …and one follow-scroll, not 60 fighting each other
  });

  it("re-draws when a re-render swapped the cursor element out from under it", () => {
    const { osmd, state } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 1, false);
    expect(state.updates).toBe(1);

    // `render()` rebuilds the cursor element; the beat has not moved, but the drawing has
    // to happen again or the re-laid-out score shows no line at all.
    state.cursorElement = { style: {}, isConnected: true } as unknown as HTMLElement;
    placeCursorAtBeat(osmd, 1, false);
    expect(state.updates).toBe(2);
  });

  it("re-shows after a hide, even at the same beat", () => {
    const { osmd, state } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 1, false);
    hideCursor(osmd);
    placeCursorAtBeat(osmd, 1, false);
    expect(state.shows).toBe(2);
  });

  it("rewinds the iterator on a backward seek", () => {
    const { osmd, state, at } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 3.1, false);
    expect(at()).toBe(3);
    placeCursorAtBeat(osmd, 0.2, false);
    expect(state.resets).toBeGreaterThan(0);
    expect(at()).toBe(0);
  });

  it("never runs ahead of the note that is sounding", () => {
    // The trap the floor exists for: the iterator can only be walked to the first entry at
    // or AFTER a timestamp, so a raw beat mid-note would land the line on the NEXT note —
    // the whole reason callers used to snap to onsets before calling.
    const { osmd, at } = fakeCursor([0, 2, 3]);
    placeCursorAtBeat(osmd, 2.99, false);
    expect(at()).toBe(2);
  });

  it("re-draws the bar wash on the line's own iterator, only when the line moves", () => {
    const { osmd, wash, state } = fakeCursor(TIED);

    placeCursorAtBeat(osmd, 0, false);
    expect(wash.shows).toBe(1);
    // Shared, not walked twice: the wash marks the bar the LINE is in, so it must be reading the
    // same iterator rather than one of its own that nothing advances.
    expect(wash.iterator).toBe((osmd as never as { cursor: { Iterator: unknown } }).cursor.Iterator);

    for (let b = 0; b < 1.9; b += 0.03) placeCursorAtBeat(osmd, b, false); // ~30 Hz, same entry
    expect(wash.shows).toBe(1); // no per-tick DOM work, exactly like the line
    expect(state.updates).toBe(1);

    placeCursorAtBeat(osmd, 2.02, false); // next entry — both move
    expect(wash.shows).toBe(2);
  });

  it("keeps the wash under the line (OSMD would paint the later cursor over it)", () => {
    const { osmd, washEl } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 0, false);
    expect(Number(washEl.style.zIndex)).toBeLessThan(-2); // below Cursor.wantedZIndex for follow:false
  });

  it("hides the wash with the line, so a stopped transport highlights no bar", () => {
    const { osmd, wash } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 0, false);
    hideCursor(osmd);
    expect(wash.hides).toBe(1);
  });

  it("re-points the wash at the fresh iterator a backward seek creates", () => {
    const { osmd, wash } = fakeCursor(TIED);
    placeCursorAtBeat(osmd, 3.1, false);
    placeCursorAtBeat(osmd, 0.2, false); // rewind → cursor.reset() swaps the iterator
    expect(wash.iterator).toBe((osmd as never as { cursor: { Iterator: unknown } }).cursor.Iterator);
  });

  it("still places on a build whose source measures cannot be read", () => {
    const { osmd, state, at } = fakeCursor(TIED, { sheet: false });
    placeCursorAtBeat(osmd, 2, false);
    expect(at()).toBe(2); // exact onsets (what every caller passed before) still land
    expect(state.updates).toBe(1);
  });
});
