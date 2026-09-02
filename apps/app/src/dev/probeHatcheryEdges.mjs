// The Hatchery at the sizes the first probe doesn't cover: a run's summary, a
// landscape phone, and an iPad in Split View (which must keep the PHONE door —
// it really is phone-width).
//
//   SHOT_DIR=... node src/dev/probeHatcheryEdges.mjs
import { chromium } from "playwright";

const OUT = process.env.SHOT_DIR ?? "/tmp";
const BASE = `http://localhost:${process.env.PORT ?? 5247}`;

const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "phone-land", width: 932, height: 430 },
  { name: "split-view", width: 507, height: 834 },
  { name: "ipad-land", width: 1194, height: 834 },
];

const browser = await chromium.launch();
const rows = [];

for (const size of SIZES) {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[pageerror ${size.name}]`, String(e).slice(0, 200)));

  await page.goto(`${BASE}/hatch-preview.html?app=1&g=5000`, { waitUntil: "networkidle" });
  await page.waitForSelector(".hxb", { timeout: 15000 });
  await page.waitForTimeout(500);

  // does anything overflow sideways, and does the door fit the screen?
  rows.push({
    screen: "door",
    size: size.name,
    ...(await page.evaluate(() => {
      const hx = document.querySelector(".hx");
      const hxb = document.querySelector(".hxb");
      const r = hxb.getBoundingClientRect();
      // an element whose RECT leaves the viewport is only a bug if nothing
      // clips it — the splash egg is deliberately bled past its panel's edge,
      // inside `overflow: hidden`, so the honest test is the document's own
      // scroll width
      const clipped = (el) => {
        for (let a = el.parentElement; a; a = a.parentElement) {
          if (getComputedStyle(a).overflowX !== "visible") return true;
        }
        return false;
      };
      const wide = [...document.querySelectorAll(".hx *")].filter((el) => {
        const r = el.getBoundingClientRect();
        return (r.right > innerWidth + 1 || r.left < -1) && !clipped(el);
      });
      return {
        px: `${Math.round(r.width)}x${Math.round(r.height)}`,
        w: +(r.width / innerWidth).toFixed(2),
        h: +(r.height / innerHeight).toFixed(2),
        vScroll: hx.scrollHeight > hx.clientHeight + 2,
        hOverflow: wide.map((el) => el.className).slice(0, 3).join(",") || "none",
        docScrollX: document.documentElement.scrollWidth > innerWidth + 1,
      };
    })),
  });
  await page.screenshot({ path: `${OUT}/edge-door-${size.name}.png`, animations: "disabled", timeout: 90000 });

  // draw the multi, skip the cinematic, land on the summary
  await page.click(".hxb-draw.is-ten");
  await page.waitForSelector(".hx-skipall", { timeout: 15000 });
  await page.click(".hx-skipall");
  await page.waitForSelector(".hx-summary", { timeout: 20000 });
  await page.waitForTimeout(400);
  rows.push({
    screen: "summary",
    size: size.name,
    ...(await page.evaluate(() => {
      const s = document.querySelector(".hx-summary");
      const g = document.querySelector(".hx-grid");
      const r = g.getBoundingClientRect();
      return {
        px: `${Math.round(r.width)}x${Math.round(r.height)}`,
        w: +(r.width / innerWidth).toFixed(2),
        h: +(r.height / innerHeight).toFixed(2),
        vScroll: s.scrollHeight > s.clientHeight + 2,
        hOverflow: r.right > innerWidth + 1 ? "grid" : "none",
      };
    })),
  });
  await page.screenshot({ path: `${OUT}/edge-summary-${size.name}.png`, animations: "disabled", timeout: 90000 });

  await ctx.close();
}

await browser.close();
const pad = (s, n) => String(s).padEnd(n);
console.log(pad("screen", 10) + pad("size", 13) + pad("px", 12) + pad("w", 7) + pad("h", 7) + pad("scrolls", 9) + pad("doc-x", 8) + "overflows-x");
for (const r of rows) {
  console.log(pad(r.screen, 10) + pad(r.size, 13) + pad(r.px, 12) + pad(r.w, 7) + pad(r.h, 7) + pad(r.vScroll, 9) + pad(r.docScrollX ?? "-", 8) + r.hOverflow);
}
