// Shoots the Hatchery's three screens at phone / tablet sizes, and measures how
// much of the viewport its content actually fills. The complaint the numbers
// answer: on an iPad in landscape the door is a phone-width column in the
// middle of a full-screen sheet of water.
//
//   SHOT_DIR=... node src/dev/probeHatcheryFit.mjs
import { chromium } from "playwright";

const OUT = process.env.SHOT_DIR ?? "/tmp";
const BASE = `http://localhost:${process.env.PORT ?? 5247}`;

const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "ipad-port", width: 834, height: 1194 },
  { name: "ipad-land", width: 1194, height: 834 },
  { name: "ipad13-land", width: 1366, height: 1024 },
];

/** width/height of an element as a fraction of the viewport. */
const fill = async (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      w: +(r.width / innerWidth).toFixed(3),
      h: +(r.height / innerHeight).toFixed(3),
      px: `${Math.round(r.width)}x${Math.round(r.height)}`,
      clipped: el.scrollHeight > el.clientHeight + 2,
    };
  }, sel);

const rows = [];
const browser = await chromium.launch();

for (const size of SIZES) {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();

  // ---- the door
  await page.goto(`${BASE}/hatch-preview.html?app=1&g=5000`, { waitUntil: "networkidle" });
  await page.waitForSelector(".hxb", { timeout: 15000 });
  await page.waitForTimeout(600);
  rows.push({ screen: "door", size: size.name, ...(await fill(page, ".hxb")) });
  rows.push({ screen: "door-art", size: size.name, ...(await fill(page, ".hxb-art")) });
  rows.push({ screen: "door-scroll", size: size.name, ...(await fill(page, ".hx")) });
  await page.screenshot({
    path: `${OUT}/door-${size.name}.png`,
    animations: "disabled",
    timeout: 90000,
  });

  // ---- one reveal, at its card
  await page.goto(`${BASE}/hatch-preview.html?rarity=legendary&key=crown`, { waitUntil: "networkidle" });
  await page.waitForSelector(".hx-card", { timeout: 20000 });
  await page.waitForTimeout(400);
  rows.push({ screen: "card", size: size.name, ...(await fill(page, ".hx-card")) });
  await page.screenshot({
    path: `${OUT}/card-${size.name}.png`,
    animations: "disabled",
    timeout: 90000,
  });

  rows.push({ screen: "card-inky", size: size.name, ...(await fill(page, ".hx-inky")) });
  await ctx.close();

  // ---- the egg, mid-charge. Its own context: reduced motion collapses the
  // whole cinematic to the card, so the stage never mounts under it.
  const mctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
  });
  const mp = await mctx.newPage();
  await mp.goto(`${BASE}/hatch-preview.html?rarity=epic&key=crown`, { waitUntil: "networkidle" });
  await mp.waitForSelector(".hx-egg-wrap", { timeout: 20000 });
  await mp.waitForTimeout(500);
  rows.push({ screen: "egg", size: size.name, ...(await fill(mp, ".hx-egg-wrap")) });
  await mp.screenshot({
    path: `${OUT}/egg-${size.name}.png`,
    animations: "disabled",
    timeout: 90000,
  });
  await mctx.close();

  // ---- the payoff beat of a legendary: rays out, pillar up, prize rising.
  // These four are re-declared by the later "water is a place" pass, so they
  // are the sizes actually on screen — measure THOSE, not the first pass.
  const rctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
  });
  const rp = await rctx.newPage();
  await rp.goto(`${BASE}/hatch-preview.html?rarity=legendary&key=crown`, { waitUntil: "networkidle" });
  await rp.waitForSelector(".hx-prize", { timeout: 25000 });
  await rp.waitForTimeout(500);
  for (const sel of [".hx-prize", ".hx-pillar", ".hx-ray", ".hx-wave"]) {
    rows.push({ screen: sel.slice(1), size: size.name, ...(await fill(rp, sel)) });
  }
  await rp.screenshot({
    path: `${OUT}/rise-${size.name}.png`,
    animations: "disabled",
    timeout: 90000,
  });
  await rctx.close();
}

await browser.close();

const pad = (s, n) => String(s).padEnd(n);
console.log(pad("screen", 14) + pad("size", 14) + pad("px", 12) + pad("w-fill", 9) + pad("h-fill", 9) + "clipped");
for (const r of rows) {
  console.log(
    pad(r.screen, 14) + pad(r.size, 14) + pad(r.px ?? "—", 12) + pad(r.w ?? "—", 9) + pad(r.h ?? "—", 9) + (r.clipped ?? "—"),
  );
}
