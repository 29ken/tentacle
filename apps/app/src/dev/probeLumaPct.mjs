/** One-off: print raw-luma percentiles for each eval photo (guard calibration). */
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { webkit } from "playwright";

const PORT = Number(process.argv[2] ?? 5199);
const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const photos = readdirSync(join(appDir, "eval", "scan", "photos")).filter((f) =>
  /\.(jpe?g|png)$/i.test(f),
);

const browser = await webkit.launch();
const page = await browser.newPage();
await page.goto(`http://localhost:${PORT}/scan-harness.html`);
for (const name of photos) {
  const r = await page.evaluate(async (url) => {
    const im = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    const s = Math.min(1, 1200 / Math.max(im.naturalWidth, im.naturalHeight));
    const w = Math.round(im.naturalWidth * s);
    const h = Math.round(im.naturalHeight * s);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(im, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < w * h; i++) {
      hist[(d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8]++;
    }
    const pct = (p) => {
      let acc = 0;
      const t = w * h * p;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= t) return v;
      }
      return 255;
    };
    return { p50: pct(0.5), p80: pct(0.8), p90: pct(0.9), p95: pct(0.95) };
  }, `/eval/scan/photos/${name}`);
  console.log(name.padEnd(26), JSON.stringify(r));
}
await browser.close();
