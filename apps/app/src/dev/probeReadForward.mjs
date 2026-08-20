/**
 * DEV PROBE — read a score the way a player does: forward, one page at a time, resting on each.
 *
 * This is the pattern that exposes a BOUNDARY. The background walk banks pages to disk ahead of
 * the reader, so a score splits in two: the pages you already visited (live pixels in memory)
 * and the pages the walk got to first (pixels only on disk). If restoring from disk can fail
 * without anything re-asking the planner, everything past the point where the walk overtook you
 * is blank — and the boundary sits wherever that happened, not at any page in particular.
 *
 *   node src/dev/probeReadForward.mjs [webkit|chromium] [pages]
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PAGES = Number(process.argv[3] ?? 28);

const snapshot = () => {
  const wrappers = [...document.querySelectorAll("[data-page][data-cssw]")];
  const scroller = [...document.querySelectorAll("div")].find(
    (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
  );
  const onScreen = scroller
    ? Math.round(scroller.scrollLeft / (scroller.clientWidth || 1)) + 1
    : -1;
  const w = wrappers.find((x) => Number(x.dataset.page) === onScreen);
  const cHost = w?.firstElementChild;
  const c = cHost?.querySelector("canvas");
  const img = cHost?.querySelector("img");
  const tiles = [...document.querySelectorAll('button[aria-label^="Page "]')].filter((t) =>
    t.querySelector("img"),
  ).length;
  const tile = [...document.querySelectorAll('button[aria-label^="Page "]')].find(
    (t) => Number(t.getAttribute("aria-label").slice(5)) === onScreen,
  );
  return {
    onScreen,
    state: c ? `canvas${c.dataset.ph === "1" ? "(ph)" : ""}` : img ? `img${img.naturalWidth === 0 ? "-BROKEN" : ""}` : "BLANK",
    tile: tile ? (tile.querySelector("img") ? "tile" : "no-tile") : "?",
    tiles,
  };
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  let hangs = 0;
  page.on("console", (m) => {
    if (m.text().includes("[HANG]")) hangs++;
    if (/Couldn|failed to render|error|re-decoding|hang-injection|timed out/i.test(m.text()))
      console.log(`   [console] ${m.text().slice(0, 200)}`);
  });
  // Fault injection: from this page on, pdf.js renders never settle — what a WebContent-side
  // worker death looks like from the reader's side (no rejection, just silence).
  const HANG = Number(process.argv[4] ?? 0);
  if (HANG) await page.addInitScript(`window.__hangFrom = ${HANG};`);
  await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-cssw]").length > 0, {
    timeout: 180000,
  });
  await page.waitForTimeout(5000);

  const turn = () =>
    page.evaluate(() => {
      const scroller = [...document.querySelectorAll("div")].find(
        (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
      );
      if (scroller) scroller.scrollBy({ left: scroller.clientWidth, behavior: "auto" });
    });

  const blanks = [];
  for (let i = 1; i <= PAGES; i++) {
    const s = await page.evaluate(snapshot);
    console.log(`page ${String(s.onScreen).padStart(2)}  ${s.state.padEnd(12)} ${s.tile.padEnd(8)} tiles=${s.tiles}`);
    if (s.state === "BLANK" || s.state === "img-BROKEN") blanks.push(s.onScreen);
    // Tap now and then so the filmstrip is up, the way a reader glancing at it would.
    if (i % 4 === 0) await page.mouse.click(207, 300).catch(() => {});
    await turn();
    await page.waitForTimeout(1500);
  }
  console.log(`\nBLANK pages while on screen: [${blanks.join(",")}]  (count ${blanks.length})`);
  console.log(`hung renders issued: ${hangs}`);

  // Tail: sit still long enough for the render deadline to fire, then look again. Under the old
  // code nothing changed here however long you waited — that IS the bug.
  if (blanks.length) {
    console.log("\nwaiting out the render deadline, then re-checking the same pages…");
    await page.waitForTimeout(30000);
    await page.mouse.click(207, 300).catch(() => {});
    await page.waitForTimeout(3000);
    const after = await page.evaluate(snapshot);
    console.log(`  on screen now: page ${after.onScreen} ${after.state} ${after.tile} tiles=${after.tiles}`);
    for (let i = 0; i < 3; i++) {
      await turn();
      await page.waitForTimeout(2000);
      const s = await page.evaluate(snapshot);
      console.log(`  page ${s.onScreen} ${s.state} ${s.tile} tiles=${s.tiles}`);
    }
  }
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
