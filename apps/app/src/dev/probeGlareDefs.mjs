/** One-off: compare clip definitions per photo, and try detectGutter on a
 *  hand-cropped book region of music-of-old (simulating the user's crop). */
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
    let all3 = 0;
    let two = 0;
    let one = 0;
    let luma250 = 0;
    const n = w * h;
    for (let i = 0; i < n; i++) {
      const r0 = d[i * 4];
      const g0 = d[i * 4 + 1];
      const b0 = d[i * 4 + 2];
      const k = (r0 >= 252) + (g0 >= 252) + (b0 >= 252);
      if (k >= 3) all3++;
      if (k >= 2) two++;
      if (k >= 1) one++;
      if ((r0 * 77 + g0 * 150 + b0 * 29) >> 8 >= 250) luma250++;
    }
    return {
      all3: (all3 / n) * 100,
      two: (two / n) * 100,
      one: (one / n) * 100,
      luma250: (luma250 / n) * 100,
    };
  }, `/eval/scan/photos/${name}`);
  console.log(
    name.padEnd(26),
    `all3=${r.all3.toFixed(2)}% two=${r.two.toFixed(2)}% one=${r.one.toFixed(2)}% luma250=${r.luma250.toFixed(2)}%`,
  );
}

// Hand-cropped book region of music-of-old (the pages occupy the top band).
const g = await page.evaluate(async () => {
  const mod = await import("/src/library/scan/spread.ts");
  const im = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = "/eval/scan/photos/music-of-old.jpg";
  });
  const w = im.naturalWidth;
  const h = im.naturalHeight;
  const x0 = Math.round(w * 0.02);
  const y0 = Math.round(h * 0.02);
  const cw = Math.round(w * 0.96);
  const ch = Math.round(h * 0.42);
  const c = document.createElement("canvas");
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(im, x0, y0, cw, ch, 0, 0, cw, ch);
  const img = ctx.getImageData(0, 0, cw, ch);
  const gx = mod.detectGutter(img);
  return { cw, ch, gx, frac: gx === null ? null : gx / cw };
});
console.log("music-of-old cropped book:", JSON.stringify(g));
await browser.close();
