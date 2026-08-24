/**
 * DEV HARNESS ONLY — build a scan PDF through the REAL save path.
 *
 * `scanPdf.ts` fakes the shape of a scan; this runs the actual production code —
 * `scanPagesToPdf` with the same `ScanProcessing` the scanner UI passes and the same
 * canvas JPEG encoder — over a synthetic photograph of a page. It exists to answer one
 * question the fake cannot: does what SAVE writes actually open in the reader?
 */
import { scanPagesToPdf, type ScanPage } from "../library/scan/pipeline.ts";
import { encodeJpeg } from "../library/scan/encodeJpeg.ts";
import type { Quad, RgbaImage } from "../library/scan/geom.ts";

/** A synthetic hand-held photo: dark table, a lit page inset in it, staves + noteheads. */
export function fakePhoto(W = 3024, H = 4032, inset = 0.08): { img: RgbaImage; quad: Quad } {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#2a2b2e";
  ctx.fillRect(0, 0, W, H);
  const x0 = W * inset;
  const y0 = H * inset;
  const pw = W * (1 - inset * 2);
  const ph = H * (1 - inset * 2);
  const grad = ctx.createLinearGradient(x0, y0, x0 + pw, y0 + ph);
  grad.addColorStop(0, "#efece4");
  grad.addColorStop(1, "#b9b5ab");
  ctx.fillStyle = grad;
  ctx.fillRect(x0, y0, pw, ph);
  ctx.fillStyle = "#1a1a1a";
  ctx.strokeStyle = "#1a1a1a";
  ctx.font = `${Math.round(ph * 0.035)}px serif`;
  ctx.textAlign = "center";
  ctx.fillText("SONATA", x0 + pw / 2, y0 + ph * 0.07);
  ctx.lineWidth = Math.max(2, ph / 900);
  for (let s = 0; s < 10; s++) {
    const top = y0 + ph * (0.12 + s * 0.085);
    const gap = ph * 0.008;
    for (let line = 0; line < 5; line++) {
      const y = top + line * gap;
      ctx.beginPath();
      ctx.moveTo(x0 + pw * 0.06, y);
      ctx.lineTo(x0 + pw * 0.94, y);
      ctx.stroke();
    }
    for (let i = 0; i < 20; i++) {
      const x = x0 + pw * 0.08 + (i * pw * 0.84) / 20;
      const y = top + ((i + s) % 9) * (gap / 2);
      ctx.beginPath();
      ctx.ellipse(x, y, gap * 0.55, gap * 0.42, -0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + gap * 0.5, y);
      ctx.lineTo(x + gap * 0.5, y - gap * 3);
      ctx.stroke();
    }
  }
  const img = ctx.getImageData(0, 0, W, H);
  const quad: Quad = [
    { x: x0, y: y0 },
    { x: x0 + pw, y: y0 },
    { x: x0 + pw, y: y0 + ph },
    { x: x0, y: y0 + ph },
  ];
  return { img, quad };
}

/** N pages through the production save path, at the production processing settings. */
export async function makeRealScanPdf(
  pages = 2,
  processing = { enhance: "document" as const, deskew: true, splitSpreads: true },
): Promise<{ bytes: Uint8Array; pageSizes: { width: number; height: number }[] }> {
  const scanPages: ScanPage[] = [];
  for (let i = 0; i < pages; i++) {
    const { img, quad } = fakePhoto();
    scanPages.push({ image: img, quad });
  }
  return scanPagesToPdf(scanPages, encodeJpeg, processing);
}
