/**
 * DEV HARNESS — run the REAL scan pipeline on REAL photographs, in a real engine,
 * and hand back pictures a human (or Claude) can judge.
 *
 * WHY: vitest proves the pipeline's arithmetic on synthetic fixtures, but the
 * constants — the illumination gain floor, the tone gamma, the unsharp amount, the
 * deskew confidence bar, and above all `BLURRY_BELOW` — are claims about real
 * paper under real lamps that no synthetic fixture can settle. This harness is the
 * middle path between "the math is right" and "Ken pointed the phone at a page":
 * it runs detectPageQuad → processedPage → sharpnessScore on photographs, at the
 * SAME working scales the capture UI uses (1600px detection copy, 1200px sharpness
 * copy), and renders side-by-side panels for inspection.
 *
 * It also CALIBRATES the blur gate: each photo is re-scored after progressive
 * re-blurs, so the report shows exactly where readable originals and unreadable
 * variants separate — that gap is where sharpness.ts's BLURRY_BELOW belongs.
 *
 * Driven by src/dev/probeScanEval.mjs (Playwright); photos live in
 * eval/scan/photos/ (git-ignored — see eval/scan/README.md for sourcing). This
 * file ships no assertions: it is an instrument, not a test.
 */
import type { Pt, Quad, RgbaImage } from "../library/scan/geom.ts";
import { detectPageQuad } from "../library/scan/detectPage.ts";
import { cappedOutputSize, flattenScanPage, processedPage } from "../library/scan/pipeline.ts";
import { glareFraction } from "../library/scan/glare.ts";
import { sharpnessScore } from "../library/scan/sharpness.ts";

/** Mirrors ScanCapture's working scales — the calibration contract. */
const DETECT_MAX_EDGE = 1600;
const PREVIEW_SRC_EDGE = 1200;

interface PhotoReport {
  name: string;
  detected: boolean;
  outW: number;
  outH: number;
  ms: { detect: number; document: number; color: number };
  /** sharpness of the original and of re-blurred variants (radius 1..4). */
  sharp: (number | null)[];
  /** clipped-highlight fraction of the page region (glare gate input). */
  glare: number;
  /** fold x (px in the flattened page) when the spread detector fired. */
  gutterX: number | null;
}

interface EvalResult {
  images: { name: string; dataUrl: string }[];
  report: PhotoReport[];
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error(`failed to load ${url}`));
    im.src = url;
  });
}

function pixelsAt(im: HTMLImageElement, w: number, h: number): RgbaImage {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(im, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function scaled(im: HTMLImageElement, maxEdge: number): RgbaImage {
  const s = Math.min(1, maxEdge / Math.max(im.naturalWidth, im.naturalHeight));
  return pixelsAt(im, Math.max(1, Math.round(im.naturalWidth * s)), Math.max(1, Math.round(im.naturalHeight * s)));
}

function toCanvas(img: RgbaImage): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d")!;
  const d = ctx.createImageData(img.width, img.height);
  d.data.set(img.data);
  ctx.putImageData(d, 0, 0);
  return c;
}

/** Box blur an RgbaImage (RGB channels), for the blur-calibration variants. */
function blurRgba(img: RgbaImage, r: number): RgbaImage {
  const { width: w, height: h } = img;
  const out = new Uint8ClampedArray(img.data.length);
  const tmp = new Float32Array(w * h);
  const chan = new Float32Array(w * h);
  const inv = 1 / (2 * r + 1);
  const ci = (i: number, n: number) => (i < 0 ? 0 : i >= n ? n - 1 : i);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < w * h; i++) chan[i] = img.data[i * 4 + c];
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let s = 0;
      for (let k = -r; k <= r; k++) s += chan[row + ci(k, w)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = s * inv;
        s += chan[row + ci(x + r + 1, w)] - chan[row + ci(x - r, w)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[ci(k, h) * w + x];
      for (let y = 0; y < h; y++) {
        out[(y * w + x) * 4 + c] = s * inv;
        s += tmp[ci(y + r + 1, h) * w + x] - tmp[ci(y - r, h) * w + x];
      }
    }
  }
  for (let i = 0; i < w * h; i++) out[i * 4 + 3] = 255;
  return { width: w, height: h, data: out };
}

const scaleQuad = (q: Quad, fx: number, fy: number): Quad =>
  [
    { x: q[0].x * fx, y: q[0].y * fy },
    { x: q[1].x * fx, y: q[1].y * fy },
    { x: q[2].x * fx, y: q[2].y * fy },
    { x: q[3].x * fx, y: q[3].y * fy },
  ] as const;

const fullFrame = (w: number, h: number): Quad =>
  [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ] as const;

/** One photo → a composite panel canvas + numbers. */
async function evalPhoto(url: string, name: string): Promise<{ panel: HTMLCanvasElement; rep: PhotoReport }> {
  const im = await loadImage(url);

  // Detection at the UI's working scale; quad rescaled to the capture copy.
  const work = scaled(im, DETECT_MAX_EDGE);
  const t0 = performance.now();
  let workQuad: Quad | null = null;
  try {
    workQuad = detectPageQuad(work);
  } catch {
    workQuad = null;
  }
  const tDetect = performance.now() - t0;

  // "Capture" copy — what the save path would decode. Full res capped a little so
  // a 40MP Commons photo doesn't make the eval interminable; the pipeline itself
  // caps output at MAX_EDGE anyway.
  const capture = scaled(im, 2400);
  const quad = workQuad
    ? scaleQuad(workQuad, capture.width / work.width, capture.height / work.height)
    : fullFrame(capture.width, capture.height);

  const size = cappedOutputSize(quad, capture.width, capture.height);
  const t1 = performance.now();
  const { page: doc, gutterX } = flattenScanPage(capture, quad, size.width, size.height, {
    deskew: true,
    enhance: "document",
    splitSpreads: true,
  });
  const tDoc = performance.now() - t1;
  const t2 = performance.now();
  const color = processedPage(capture, quad, size.width, size.height, {
    deskew: true,
    enhance: "color",
  });
  const tColor = performance.now() - t2;
  const orig = processedPage(capture, quad, size.width, size.height, {});

  // Blur-gate calibration at the UI's sharpness scale.
  const prev = scaled(im, PREVIEW_SRC_EDGE);
  const prevQuad = workQuad
    ? scaleQuad(workQuad, prev.width / work.width, prev.height / work.height)
    : undefined;
  const sharp: (number | null)[] = [sharpnessScore(prev, prevQuad)];
  for (const r of [1, 2, 3, 4]) sharp.push(sharpnessScore(blurRgba(prev, r), prevQuad));
  const glare = glareFraction(prev, prevQuad);

  // Compose: photo+quad | original warp | document finish | color finish.
  const H = 460;
  const pad = 8;
  const cap = 26;
  const photoW = Math.round((capture.width / capture.height) * H);
  const outW = Math.round((size.width / size.height) * H);
  const panel = document.createElement("canvas");
  panel.width = photoW + outW * 3 + pad * 5;
  panel.height = H + cap * 2 + pad * 2;
  const ctx = panel.getContext("2d")!;
  ctx.fillStyle = "#181818";
  ctx.fillRect(0, 0, panel.width, panel.height);
  ctx.fillStyle = "#eee";
  ctx.font = "14px system-ui";
  const s0 = sharp[0] === null ? "null" : sharp[0]!.toFixed(3);
  ctx.fillText(
    `${name} — detected: ${workQuad ? "yes" : "NO (full frame)"} · sharp ${s0} (blur1..4: ${sharp
      .slice(1)
      .map((s) => (s === null ? "null" : s!.toFixed(2)))
      .join(" ")}) · glare ${(glare * 100).toFixed(1)}% · ${
      gutterX !== null ? `FOLD @ ${(gutterX / size.width).toFixed(2)}` : "no fold"
    } · detect ${tDetect.toFixed(0)}ms doc ${tDoc.toFixed(0)}ms`,
    pad,
    17,
  );

  const draw = (imgOrCanvas: HTMLCanvasElement, x: number, w: number, label: string) => {
    ctx.drawImage(imgOrCanvas, x, cap + pad, w, H);
    ctx.fillStyle = "#bbb";
    ctx.font = "13px system-ui";
    ctx.fillText(label, x, cap + pad + H + 16);
    ctx.fillStyle = "#eee";
  };

  if (gutterX !== null) {
    // Mark the fold on the document panel the way the capture preview does.
    const xi = Math.max(1, Math.min(doc.width - 2, Math.round(gutterX)));
    for (let y = 0; y < doc.height; y++) {
      if (y % 16 >= 10) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const i = (y * doc.width + xi + dx) * 4;
        doc.data[i] = 64;
        doc.data[i + 1] = 140;
        doc.data[i + 2] = 255;
      }
    }
  }

  const photoCanvas = toCanvas(capture);
  {
    const pctx = photoCanvas.getContext("2d")!;
    pctx.strokeStyle = "#4af";
    pctx.lineWidth = Math.max(2, capture.width / 400);
    pctx.beginPath();
    (quad as readonly Pt[]).forEach((p, i) => (i ? pctx.lineTo(p.x, p.y) : pctx.moveTo(p.x, p.y)));
    pctx.closePath();
    pctx.stroke();
  }
  draw(photoCanvas, pad, photoW, "photo + detected quad");
  draw(toCanvas(orig), photoW + pad * 2, outW, "warp only (Photo)");
  draw(toCanvas(doc), photoW + outW + pad * 3, outW, "document (Scan)");
  draw(toCanvas(color), photoW + outW * 2 + pad * 4, outW, "color (Color)");

  return {
    panel,
    rep: {
      name,
      detected: !!workQuad,
      outW: size.width,
      outH: size.height,
      ms: { detect: Math.round(tDetect), document: Math.round(tDoc), color: Math.round(tColor) },
      sharp,
      glare,
      gutterX,
    },
  };
}

async function runEval(urls: { url: string; name: string }[]): Promise<EvalResult> {
  const images: { name: string; dataUrl: string }[] = [];
  const report: PhotoReport[] = [];
  const root = document.getElementById("root")!;
  for (const { url, name } of urls) {
    const status = document.getElementById("status")!;
    status.textContent = `evaluating ${name}…`;
    const { panel, rep } = await evalPhoto(url, name);
    root.appendChild(panel);
    images.push({ name, dataUrl: panel.toDataURL("image/png") });
    report.push(rep);
  }
  document.getElementById("status")!.textContent = `done — ${urls.length} photos`;
  return { images, report };
}

declare global {
  interface Window {
    __scanEval: typeof runEval;
  }
}
window.__scanEval = runEval;
