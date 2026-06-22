import type { Arrow } from "./annotate.ts";

/**
 * Flatten the on-screen annotated sheet — OSMD's coloured engraving plus the
 * ↑/↓ intonation arrows that float over it as HTML — into a single PNG the
 * player can save or share. The note/stem colours are already baked into OSMD's
 * own SVG (see annotate.colorNotes); only the arrows live outside it, so we
 * re-draw those as SVG <text> at the same notehead anchors before rasterising.
 *
 * Pure DOM read + canvas: no network, and no fonts beyond the system arrow
 * glyphs (the music itself is drawn by OSMD as vector paths, so it needs none).
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * @param host  the `.score-host` that holds OSMD's `<svg>` page(s)
 * @param wrap  the scroll container the arrows are positioned within (their
 *              offsetParent) — so host and arrows share one coordinate space
 * @param arrows the same ↑/↓ overlays AnnotatedScore renders on screen
 * @param scale device-pixel multiplier for a crisp bitmap (default 2)
 */
export async function annotatedScoreToPng(
  host: HTMLElement,
  wrap: HTMLElement,
  arrows: Arrow[],
  scale = 2,
): Promise<Blob> {
  const { markup, width, height } = buildStandaloneSvg(host, wrap, arrows);
  return svgToPng(markup, width, height, scale);
}

/** Map an element's on-screen rect into the wrap's content space — the same
 *  space the arrows are laid out in (see annotate.clientPointToWrapSpace). We
 *  assume no ancestor transform is active: the page-entry scale animation is
 *  long over by the time a report's export button is tapped, so visual scale ≈ 1. */
function wrapSpaceRect(el: Element, wrapRect: DOMRect, wrap: HTMLElement) {
  const r = el.getBoundingClientRect();
  return {
    left: r.left - wrapRect.left + wrap.scrollLeft,
    top: r.top - wrapRect.top + wrap.scrollTop,
    width: r.width,
    height: r.height,
  };
}

function buildStandaloneSvg(host: HTMLElement, wrap: HTMLElement, arrows: Arrow[]) {
  const pages = Array.from(host.querySelectorAll("svg"));
  if (pages.length === 0) throw new Error("the score hasn't finished rendering yet");
  const wrapRect = wrap.getBoundingClientRect();
  const placed = pages.map((svg) => ({ svg, box: wrapSpaceRect(svg, wrapRect, wrap) }));

  // Bounding box over every page and arrow, with a little air for arrows that
  // poke above the top staff (they anchor at the notehead and rise from there).
  const PAD = 16;
  let maxX = 0;
  let maxY = 0;
  for (const { box } of placed) {
    maxX = Math.max(maxX, box.left + box.width);
    maxY = Math.max(maxY, box.top + box.height);
  }
  for (const a of arrows) maxX = Math.max(maxX, a.left + 10);
  const width = Math.ceil(maxX + PAD);
  const height = Math.ceil(maxY + PAD);

  const root = document.createElementNS(SVG_NS, "svg");
  root.setAttribute("xmlns", SVG_NS);
  root.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.setAttribute("viewBox", `0 0 ${width} ${height}`);

  // Sheet music always sits on white paper (OSMD draws black ink).
  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", "#ffffff");
  root.appendChild(bg);

  for (const { svg, box } of placed) {
    // Nest each OSMD page as its own <svg> viewport at the on-screen offset. A
    // nested svg keeps its own width/height/viewBox, so the engraving lands
    // pixel-for-pixel as drawn — no assumptions about OSMD's coordinate system.
    const page = svg.cloneNode(true) as SVGSVGElement;
    page.removeAttribute("id"); // avoid id clashes once it's a child element
    page.setAttribute("x", String(box.left));
    page.setAttribute("y", String(box.top));
    if (!page.getAttribute("width")) page.setAttribute("width", String(box.width));
    if (!page.getAttribute("height")) page.setAttribute("height", String(box.height));
    root.appendChild(page);
  }

  for (const a of arrows) {
    const t = document.createElementNS(SVG_NS, "text");
    t.setAttribute("x", String(a.left));
    // On screen the glyph is anchored at the notehead top-centre and pushed up;
    // a baseline at the anchor reproduces "arrow sits just above the note".
    t.setAttribute("y", String(a.top));
    t.setAttribute("fill", a.color);
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("font-size", "15");
    t.setAttribute("font-weight", "800");
    t.setAttribute("font-family", "system-ui, -apple-system, sans-serif");
    t.textContent = a.dir === "up" ? "↑" : "↓";
    root.appendChild(t);
  }

  return { markup: new XMLSerializer().serializeToString(root), width, height };
}

async function svgToPng(markup: string, width: number, height: number, scale: number): Promise<Blob> {
  const svgUrl = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("could not rasterise the sheet"));
      img.src = svgUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2D context unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
