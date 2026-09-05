/**
 * DEV PROBE — in "Your Inky", is the tile grid the ONLY thing that scrolls?
 *
 *   npx vite --port 5241 --strictPort         # from apps/app
 *   node src/dev/probeCustScroll.mjs [chromium|webkit] [outDir]
 *
 * WHY IT EXISTS: the whole sheet used to be one scroller, so a flick moved Inky, the purse and
 * the rail along with the tiles — and at either end the leftover travel went to the document
 * behind, which on iOS drags `position: fixed` layers with it, so the sheet slid off its own
 * edges and the den showed through (Ken, 2026-09-05). The sheet is now a pinned frame with the
 * grid as its one scroll region.
 *
 * Three claims, and a blindness control for each:
 *   1. tall screen — the sheet itself does not scroll, the grid does, and the frame does not
 *      move a pixel when the grid is scrolled to its end;
 *   2. nothing chains to the document (a 3000px page is planted behind the sheet on purpose);
 *   3. short screen (a landscape phone) — the pin is height-gated OFF, so the sheet still
 *      scrolls rather than crushing the grid to a sliver.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const OUT = process.argv[3] ?? "/tmp/inky-cust-scroll";
const BASE = "http://localhost:5241/inky-fit-harness.html?sheet=1";

mkdirSync(OUT, { recursive: true });
const browser = await engine.launch();
const fail = [];
const note = (m) => console.log("   " + m);

/** A loud, tall page UNDER the sheet: if the sheet ever slides, this is what shows. */
const PLANT_BEHIND = () => {
  const behind = document.createElement("div");
  behind.id = "probe-behind";
  behind.style.cssText = "height:3000px;background:repeating-linear-gradient(45deg,#f0f,#f0f 20px,#0f0 20px,#0f0 40px)";
  document.body.insertBefore(behind, document.body.firstChild);
};

const geom = () =>
  page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    const scr = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return {
        scrollable: el.scrollHeight - el.clientHeight > 1,
        over: el.scrollHeight - el.clientHeight,
        top: Math.round(el.scrollTop),
        client: el.clientHeight,
      };
    };
    return {
      sheet: scr(".ink-cust"),
      grid: scr(".ink-parts"),
      header: box(".sk-collection-top"),
      stage: box(".ink-cust-stage"),
      rail: box(".ink-cat-rail"),
      hint: box(".den-hint"),
      pageY: Math.round(window.scrollY),
      tiles: document.querySelectorAll(".ink-part").length,
    };
  });

let page;

// ---------------------------------------------------------------- 1 + 2. tall
for (const [label, viewport] of [
  ["phone", { width: 390, height: 844 }],
  ["tablet-portrait", { width: 834, height: 1194 }],
  ["tablet-landscape", { width: 1194, height: 834 }],
]) {
  page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => fail.push(`${label}: page error: ${e.message}`));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".ink-parts");
  await page.evaluate(PLANT_BEHIND);
  // Hat is by far the longest category (38 of them), so the grid definitely overflows
  await page.evaluate(() => {
    document.querySelector('.ink-cat[aria-label="Hat"]').click();
  });
  await page.waitForTimeout(400);

  const before = await geom();
  await page.screenshot({ path: `${OUT}/${label}-top.png`, animations: "disabled", timeout: 90000 });

  if (before.sheet?.scrollable) fail.push(`${label}: the SHEET still scrolls (${before.sheet.over}px of overflow)`);
  if (!before.grid?.scrollable) fail.push(`${label}: the tile grid does not scroll — nothing to pick past the fold`);
  note(`${label}: ${before.tiles} tiles, grid overflow ${before.grid?.over}px in a ${before.grid?.client}px window`);

  // drive the grid to its very end, the way a flick does
  await page.evaluate(() => {
    const g = document.querySelector(".ink-parts");
    g.scrollTop = g.scrollHeight;
  });
  await page.waitForTimeout(300);
  const after = await geom();
  await page.screenshot({ path: `${OUT}/${label}-scrolled.png`, animations: "disabled", timeout: 90000 });

  for (const k of ["header", "stage", "rail", "hint"]) {
    if (!before[k]) fail.push(`${label}: ${k} is not on the page`);
    else if (before[k].top !== after[k].top)
      fail.push(`${label}: ${k} moved ${after[k].top - before[k].top}px when the grid was scrolled`);
  }
  if (after.pageY !== 0) fail.push(`${label}: the document behind scrolled to ${after.pageY}`);
  if (after.grid.top < after.grid.over - 1)
    fail.push(`${label}: the grid stopped short of its end (${after.grid.top}/${after.grid.over})`);

  // the last tile has to be reachable, not clipped under the frame
  const lastTile = await page.evaluate(() => {
    const g = document.querySelector(".ink-parts");
    const t = [...g.querySelectorAll(".ink-part")].at(-1);
    const gr = g.getBoundingClientRect();
    const tr = t.getBoundingClientRect();
    return { fullyInside: tr.bottom <= gr.bottom + 1 && tr.top >= gr.top - 1, slack: Math.round(gr.bottom - tr.bottom) };
  });
  if (!lastTile.fullyInside) fail.push(`${label}: the last tile is not reachable (slack ${lastTile.slack}px)`);

  // CONTROL: the measurement must be able to see a shift at all. Hand the scroll
  // back to the sheet the way it used to be and check the frame really does move.
  await page.addStyleTag({
    content: `html[data-skin="deep"] .ink-cust{overflow-y:auto!important}
              html[data-skin="deep"] .ink-cust .ink-parts{overflow:visible!important;flex:none!important}
              html[data-skin="deep"] .ink-cust-section{flex:none!important}`,
  });
  await page.evaluate(() => {
    const s = document.querySelector(".ink-cust");
    s.scrollTop = s.scrollHeight;
  });
  await page.waitForTimeout(300);
  const control = await geom();
  if (control.rail.top === before.rail.top)
    fail.push(`${label}: CONTROL — the rail did not move even with the sheet scrolling; probe is blind`);
  else note(`${label}: control ok — the old one-scroller sheet moves the rail ${control.rail.top - before.rail.top}px`);

  await page.close();
}

// ------------------------------------------------------- 3. short: gated OFF
page = await browser.newPage({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2 });
page.on("pageerror", (e) => fail.push(`landscape-phone: page error: ${e.message}`));
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForSelector(".ink-parts");
await page.evaluate(PLANT_BEHIND);
await page.waitForTimeout(400);
const short = await geom();
await page.screenshot({ path: `${OUT}/landscape-phone.png`, animations: "disabled", timeout: 90000 });
if (!short.sheet?.scrollable)
  fail.push(`landscape-phone: the sheet is pinned on a ${short.sheet?.client}px-tall screen — the grid has nowhere to go`);
else note(`landscape-phone: sheet still scrolls (${short.sheet.over}px), as the height gate intends`);
const contained = await page.evaluate(() =>
  getComputedStyle(document.querySelector(".ink-cust")).overscrollBehaviorY,
);
if (!["none", "contain"].includes(contained))
  fail.push(`landscape-phone: overscroll-behavior-y is "${contained}" — a flick can still reach the den`);
await page.close();

await browser.close();
if (fail.length) {
  console.error("FAIL\n" + fail.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
console.log(`PASS — the frame is pinned, only the tiles scroll, nothing reaches the page behind; shots in ${OUT}`);
