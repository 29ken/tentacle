/**
 * DEV PROBE — can a reader whose page cache is ALREADY poisoned get the score back?
 *
 * `probeBlankCache.mjs` proves the reader no longer banks a page it failed to draw. This one is
 * about the devices that already did: a score read fine, one bad moment banked white copies of
 * its pages, and every open since has shown empty sheets — the pixels on disk outlive the app,
 * so nothing about restarting helps. Shipping the guard alone would leave those scores broken
 * for ever.
 *
 * So: let the reader bank the document properly, overwrite every stored page with white (which
 * is exactly the state the old build left behind), reload, and see whether the music comes back.
 *
 *   node src/dev/probeBlankCacheHeal.mjs [webkit|chromium] [pages]
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PAGES = Number(process.argv[3] ?? 8);

const INK = `(async (src) => {
  const bmp = await createImageBitmap(src);
  const c = document.createElement("canvas");
  c.width = 64; c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, 64, 64);
  x.drawImage(bmp, 0, 0, 64, 64);
  bmp.close?.();
  const d = x.getImageData(0, 0, 64, 64).data;
  let dark = 0;
  for (let i = 0; i < d.length; i += 4) {
    if ((d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) < 250) dark++;
  }
  return dark / (64 * 64);
})`;

const cacheReport = async (page) =>
  page.evaluate(
    async ([inkSrc]) => {
      const ink = eval(inkSrc);
      const store = await caches.open("tentacle-pages-v1");
      const out = [];
      for (const req of await store.keys()) {
        const m = /\/(\d+)\.jpg$/.exec(req.url);
        if (!m) continue;
        const blob = await (await store.match(req)).blob();
        out.push({ n: Number(m[1]), bytes: blob.size, ink: await ink(blob) });
      }
      return out.sort((a, b) => a.n - b.n);
    },
    [INK],
  );

const shown = async (page) =>
  page.evaluate(
    async ([inkSrc]) => {
      const ink = eval(inkSrc);
      const scroller = [...document.querySelectorAll("div")].find(
        (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
      );
      const onScreen = scroller
        ? Math.round(scroller.scrollLeft / (scroller.clientWidth || 1)) + 1
        : -1;
      const w = [...document.querySelectorAll("[data-page][data-cssw]")].find(
        (x) => Number(x.dataset.page) === onScreen,
      );
      const host = w?.firstElementChild;
      const img = host?.querySelector("img");
      const canvas = host?.querySelector("canvas");
      const src = img ?? canvas;
      if (!src) return { onScreen, kind: "BLANK", ink: 0 };
      if (img && img.naturalWidth === 0) return { onScreen, kind: "img-BROKEN", ink: 0 };
      return { onScreen, kind: img ? "img" : "canvas", ink: await ink(src) };
    },
    [INK],
  );

const turn = (page) =>
  page.evaluate(() => {
    const scroller = [...document.querySelectorAll("div")].find(
      (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
    );
    if (scroller) scroller.scrollBy({ left: scroller.clientWidth, behavior: "auto" });
  });

const readForward = async (page, label) => {
  console.log(`\n${label}`);
  const blank = [];
  for (let i = 1; i <= PAGES; i++) {
    const s = await shown(page);
    console.log(
      `  page ${String(s.onScreen).padStart(2)}  ${s.kind.padEnd(11)} ink=${s.ink.toFixed(4)}${s.ink < 0.005 ? "  <-- BLANK" : ""}`,
    );
    if (s.ink < 0.005) blank.push(s.onScreen);
    await turn(page);
    await page.waitForTimeout(2500);
  }
  return blank;
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (/blank/i.test(m.text())) console.log(`   [console] ${m.text().slice(0, 140)}`);
  });

  await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-cssw]").length > 0, {
    timeout: 180000,
  });
  console.log("banking the document normally…");
  await page.waitForTimeout(30000);

  const before = await cacheReport(page);
  console.log(
    `cached ${before.length} pages, all with ink: ${before.every((c) => c.ink > 0.005)}`,
  );

  // Become the broken device: every stored page replaced by the white copy the old build banked.
  const poisoned = await page.evaluate(async () => {
    const store = await caches.open("tentacle-pages-v1");
    const c = document.createElement("canvas");
    c.width = 1242;
    c.height = 1600;
    const x = c.getContext("2d");
    x.fillStyle = "#fff";
    x.fillRect(0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
    let n = 0;
    for (const req of await store.keys()) {
      if (!/\/\d+\.jpg$/.test(req.url)) continue;
      await store.put(req, new Response(blob, { headers: { "Content-Type": "image/jpeg" } }));
      n++;
    }
    return { pages: n, bytes: blob.size };
  });
  const after = await cacheReport(page);
  console.log(
    `\nPOISONED ${poisoned.pages} pages with a ${poisoned.bytes}B white JPEG — cache now has ink on ${after.filter((c) => c.ink > 0.005).length} of ${after.length}`,
  );

  // Open it again the way the app does after the web content process was killed: the in-memory
  // session is gone, the stored pixels are not. NOT a page reload — that throws Cache Storage
  // away in a playwright context, which would quietly turn this into a first open.
  await page.evaluate(() => window.__coldOpen());
  await page.waitForFunction(() => document.querySelectorAll("[data-cssw]").length > 0, {
    timeout: 180000,
  });
  const survived = await cacheReport(page);
  console.log(
    `cold open: the store still holds ${survived.length} pages, ink on ${survived.filter((c) => c.ink > 0.005).length}`,
  );
  await page.waitForTimeout(5000);

  const blank = await readForward(page, "reading the poisoned score:");
  console.log(`\nblank pages: [${blank.join(",")}] (count ${blank.length})`);

  const healed = await cacheReport(page);
  const white = healed.filter((c) => c.ink < 0.005).map((c) => c.n);
  console.log(
    `page cache now: ${healed.length} pages, white copies remaining: [${white.join(",")}]`,
  );
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
