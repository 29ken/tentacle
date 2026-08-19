/**
 * DEV PROBE — how many LAYOUT SIGNATURES does one open of a score write pixels under?
 *
 * The page store is keyed by (document, layout): host box, axis, dpr, pages-per-screen. Every
 * distinct key is a full second copy of the document to render and bank. If something changes
 * the host box shortly AFTER the reader opens — on iOS, hiding the status bar, a safe-area
 * inset settling, the keyboard — the reader rebuilds, and the walk starts banking the whole
 * score again under a new key while the first key's copy is still being written.
 *
 * The index in localStorage is one row per (doc, layout), so it answers this without touching
 * the app: open, let it settle, resize, let it settle, print the rows.
 *
 *   node src/dev/probeLayoutKeys.mjs [webkit|chromium]
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const INDEX_KEY = "tentacle.pagecache.index";

const rows = () =>
  JSON.parse(localStorage.getItem("tentacle.pagecache.index") ?? "[]").map(
    (r) => `${r.layoutKey} pages=${r.pages} bytes=${Math.round(r.bytes / 1024)}KB`,
  );

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({ viewport: { width: 414, height: 896 } });
  const page = await ctx.newPage();
  await page.goto("http://localhost:5199/pdf-harness.html?pages=12", {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-cssw]").length > 0, {
    timeout: 120000,
  });
  // The shell-driven host-box change, landing just after the reader opens — 20px shorter, as
  // hiding a status bar or a safe-area inset settling would. This is the case the walk must not
  // spend a whole document on.
  await page.waitForTimeout(Number(process.argv[3] ?? 400));
  await page.setViewportSize({ width: 414, height: 876 });
  await page.waitForTimeout(12000);
  console.log("after early resize + settle:", await page.evaluate(rows));
  console.log(`INDEX_KEY = ${INDEX_KEY}`);

  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
