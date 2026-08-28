/**
 * The MusicXML half of the library board's covers: engrave a score's FIRST PAGE, small.
 *
 * A scan's cover is a photograph of paper — `covers.ts` decodes one out of the PDF. A score has
 * no pixels anywhere until OSMD draws them, so its cover has to be engraved on purpose. That is
 * a heavier thing to do, and this file is mostly about keeping it from being felt:
 *
 *  - PAGE 1 ONLY, AND ONLY ONCE. The instance is put into the reader's own frozen A4 page mode
 *    (`prepareFrozen`), so the cover is a genuine first page — broken where the reader would
 *    break it, engraved at the same margins — and then only its first `<svg>` is kept. The
 *    result goes straight into the durable cover store, so no score is ever engraved twice.
 *  - A MEASURE CEILING. `drawUpToMeasureNumber` stops the graphical pass a little past what an
 *    A4 page can hold (`COVER_MEASURES`). Page 1 is complete either way — a page break is
 *    decided by capacity, and capacity is reached long before the ceiling — but a 400-bar
 *    symphony now costs one page of layout instead of forty.
 *  - A PARSE CEILING. `osmd.load` is synchronous and unbudgeted: it blocks the main thread for
 *    as long as the file takes, which for a big orchestral score is seconds. The library is the
 *    app's front door, so a score whose parse is estimated over `COVER_MAX_PARSE_MS` simply
 *    keeps its glyph. This is the same judgement `LibraryDetail` already makes when it refuses
 *    to preview a big score inline (`PREVIEW_MAX_NOTES`), for the same reason.
 *
 * Everything is loaded through `await import()` — OSMD is 1.2MB of engraver in its own chunk, and
 * a library whose scores all have covers must never pay for it. After the first pass, that is
 * every session.
 *
 * WHY AN SVG RASTERISED THROUGH AN <img> rather than OSMD's canvas backend: this app already
 * ships that exact conversion in `scoring/exportScore.ts` (the annotated-sheet export), so the
 * one genuinely uncertain part — whether the engraving survives the trip with its glyphs intact
 * — is a question this codebase has already answered yes to in production.
 */
import { COVER_MAX_PX, COVER_QUALITY, coverBox } from "./covers.ts";

/**
 * How far into the score to lay out.
 *
 * A frozen A4 page holds roughly four to six systems; at eight bars to a system that is under
 * fifty measures, so sixty-four leaves room for a densely-engraved page while still bounding
 * the work to O(one page) for a score of any length.
 */
export const COVER_MEASURES = 64;

/**
 * Longest parse this will start, in estimated milliseconds (see `estimateParseMs`, which
 * calibrates itself against real parses on this device).
 *
 * 1500ms is about 600KB of MusicXML with the default estimate. Past that the score keeps its
 * glyph: a cover is worth a moment of engraving, never a visibly frozen library.
 */
export const COVER_MAX_PARSE_MS = 1500;

/**
 * OSMD's zoom for the cover pass.
 *
 * The reader uses `CANONICAL_SCALE` (2) because its pages are read at full size and its
 * annotation anchors are pinned to that scale. A cover is 320px on its longest edge, so drawing
 * the same A4 page at 1 is half the width, a quarter of the pixels, and still four times the
 * resolution the tile can show. Pagination is computed in OSMD units, not pixels, so the page
 * breaks are identical either way — only the raster is smaller.
 */
const COVER_ZOOM = 1;

/**
 * Engrave the first page of the score at `url` and return it as a small JPEG.
 *
 * Null whenever a cover cannot be had — no MusicXML, a parse too big to be worth it, an OSMD
 * that refuses the file, a rasteriser that will not decode the result. The tile keeps the glyph
 * it already had in every one of those cases, so nothing here needs to succeed.
 */
export async function renderScoreCover(url: string): Promise<Blob | null> {
  let host: HTMLDivElement | null = null;
  let osmd: { clear?: () => void } | null = null;
  try {
    const [{ OpenSheetMusicDisplay }, scoreView, { estimateParseMs, nextFrame }, frozen] =
      await Promise.all([
        import("opensheetmusicdisplay"),
        import("../omr/ScoreView.tsx"),
        import("../ui/osmdView.ts"),
        import("./layout/frozenLayout.ts"),
      ]);

    const xml = await scoreView.loadMusicXml(url);
    if (!xml || estimateParseMs(xml) > COVER_MAX_PARSE_MS) return null;

    // The whole pass below blocks the main thread. Yield first so it never lands inside the
    // frame that is still animating the scroll or the tap that brought this tile into view.
    await nextFrame();

    host = document.createElement("div");
    // Off-screen but LAID OUT: OSMD measures its container, and a `display: none` host engraves
    // into a zero-width page. Same shape as PerPageScoreView's capture host.
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none";
    const page = document.createElement("div");
    // OSMD reads the PAGE WIDTH off its container, so the container has to be the frozen page's
    // 72 units expressed in pixels at the zoom being used: units x UnitInPixels x zoom.
    // `frozenPageWidthPx()` is that product at CANONICAL_SCALE, so this is it at COVER_ZOOM.
    page.style.width = `${(frozen.frozenPageWidthPx() / frozen.CANONICAL_SCALE) * COVER_ZOOM}px`;
    host.appendChild(page);
    document.body.appendChild(host);

    const instance = new OpenSheetMusicDisplay(page, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compact",
      // A cover WANTS its title block: it is the half of a first page that names the piece at a
      // glance, which is the entire job of a cover. (The readers turn it off because they show
      // the title in their own chrome.)
      drawTitle: true,
      drawComposer: true,
    });
    osmd = instance as unknown as { clear?: () => void };
    scoreView.prepareFrozen(instance);
    try {
      await instance.load(xml);
    } catch {
      // Not a score OSMD can read. Drop it from both XML tiers exactly as the readers do, so the
      // next attempt re-fetches instead of failing from disk for ever.
      scoreView.evictMusicXml(url);
      return null;
    }
    instance.setOptions({ drawFromMeasureNumber: 1, drawUpToMeasureNumber: COVER_MEASURES });
    instance.zoom = COVER_ZOOM;
    instance.render();

    // OSMD emits one <svg> per page; the first is page 1, which is the only one a cover wants.
    const svg = page.querySelector("svg");
    if (!svg) return null;
    return await rasterise(svg);
  } catch {
    return null;
  } finally {
    try {
      osmd?.clear?.();
    } catch {
      /* best effort — the host goes either way, and with it the engraving */
    }
    host?.remove();
  }
}

/**
 * Draw an engraved page into a cover-sized JPEG.
 *
 * The page is serialised and handed to an `<img>`, which is the one route that rasterises an SVG
 * without re-implementing its layout. Note the WHITE fill: OSMD draws black ink and no background,
 * and un-painted canvas encodes to BLACK in a JPEG — a cover that is a black rectangle is the
 * exact failure this project has hit before with scanned pages.
 */
async function rasterise(svg: SVGSVGElement): Promise<Blob | null> {
  const width = Number(svg.getAttribute("width")) || svg.getBoundingClientRect().width;
  const height = Number(svg.getAttribute("height")) || svg.getBoundingClientRect().height;
  if (!(width > 0) || !(height > 0)) return null;

  const clone = svg.cloneNode(true) as SVGSVGElement;
  // Serialising a live element does not always carry the namespaces an <img> needs to parse the
  // result as SVG at all; setting them is cheap and makes the markup self-contained.
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  const markup = new XMLSerializer().serializeToString(clone);
  const svgUrl = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("could not rasterise the engraving"));
      img.src = svgUrl;
    });
    const box = coverBox(width, height, COVER_MAX_PX);
    const canvas = document.createElement("canvas");
    canvas.width = box.w;
    canvas.height = box.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, box.w, box.h);
    ctx.drawImage(img, 0, 0, box.w, box.h);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", COVER_QUALITY),
    );
    // Zero the canvas rather than waiting for GC — iOS reclaims backing store later than the
    // jetsam killer runs (see `covers.ts`).
    canvas.width = 0;
    canvas.height = 0;
    return blob;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
