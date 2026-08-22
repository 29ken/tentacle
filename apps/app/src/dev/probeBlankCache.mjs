/**
 * DEV PROBE — does a render that painted NOTHING get banked as if it were the score?
 *
 * The reported symptom is a piece that is blank "for ever": it read fine, something failed once,
 * and from then on every open shows empty sheets with no error and no way back. The suspicion is
 * that the durable page cache is holding white pixels — banked during a moment when pdf.js could
 * not get the images ready — and the reader keeps preferring them over the PDF, because a white
 * JPEG is a perfectly valid JPEG.
 *
 * So this probe makes that moment happen on purpose (`__blankFrom` / `__blankRenders`, see
 * `pdfjs.ts`), lets it pass, and then asks the two questions that separate a transient failure
 * from a permanent one:
 *
 *   1. what is actually IN the page cache — ink, or white?
 *   2. once the injection is inert, does the reader recover, or keep showing the white copy?
 *
 *   node src/dev/probeBlankCache.mjs [webkit|chromium] [pages] [blankFrom] [blankRenders]
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PAGES = Number(process.argv[3] ?? 8);
const BLANK_FROM = Number(process.argv[4] ?? 3);
const BLANK_RENDERS = Number(process.argv[5] ?? 40);

/** Ink in a bitmap-ish source: fraction of pixels that are not near-white, on a 64x64 sample. */
const INK = `(async (src) => {
  const bmp = await createImageBitmap(src);
  const c = document.createElement("canvas");
  c.width = 64; c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, 64, 64);
  x.drawImage(bmp, 0, 0, 64, 64);
  bmp.close?.();
  const d = x.getImageData(0, 0, 64, 64).data;
  let dark = 0, min = 255;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
    if (l < 250) dark++;
    if (l < min) min = l;
  }
  return { ink: dark / (64 * 64), min: Math.round(min) };
})`;

/** What the page cache actually holds, page by page. */
const cacheReport = async (page) =>
  page.evaluate(
    async ([inkSrc]) => {
      const ink = eval(inkSrc);
      const store = await caches.open("tentacle-pages-v1");
      const out = [];
      for (const req of await store.keys()) {
        const m = /\/(\d+)\.jpg$/.exec(req.url);
        if (!m) continue;
        const res = await store.match(req);
        const blob = await res.blob();
        const layout = req.url.split("/").slice(-2, -1)[0];
        out.push({ n: Number(m[1]), layout, bytes: blob.size, ...(await ink(blob)) });
      }
      return out.sort((a, b) => a.n - b.n);
    },
    [INK],
  );

/** What the reader is SHOWING for the page on screen. */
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
      if (!src) return { onScreen, kind: "BLANK", ink: 0, min: 255 };
      const kind = img ? (img.naturalWidth === 0 ? "img-BROKEN" : "img") : "canvas";
      if (kind === "img-BROKEN") return { onScreen, kind, ink: 0, min: 255 };
      return { onScreen, kind, ...(await ink(src)) };
    },
    [INK],
  );

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  // Tallied rather than printed: a page that is GENUINELY blank cannot be told from one that
  // failed to draw, so the re-render is bounded — and the tally is how you check the bound is
  // holding instead of quietly spinning on an empty page.
  const warns = new Map();
  page.on("console", (m) => {
    const t = m.text();
    if (/blank-injection|isn't ready|re-decoding|failed to render/i.test(t))
      console.log(`   [console] ${t.slice(0, 160)}`);
    const w = /\[PdfReader\] (?:cached )?page (\d+) (.+)$/.exec(t);
    if (w) {
      const key = w[2].slice(0, 40);
      warns.set(key, (warns.get(key) ?? 0) + 1);
    }
  });
  await page.addInitScript(
    `window.__blankFrom = ${BLANK_FROM}; window.__blankRenders = ${BLANK_RENDERS};`,
  );
  await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-cssw]").length > 0, {
    timeout: 180000,
  });

  console.log(`\nletting the background walk bank the document (blank from p${BLANK_FROM})…`);
  await page.waitForTimeout(30000);

  const cached = await cacheReport(page);
  console.log(`\nWHAT THE PAGE CACHE HOLDS (${cached.length} pages banked)`);
  for (const c of cached) {
    const verdict = c.ink < 0.005 ? "  <-- WHITE, no ink" : "";
    console.log(
      `  page ${String(c.n).padStart(2)}  ${String(c.bytes).padStart(7)}B  ink=${c.ink.toFixed(4)}  min=${String(c.min).padStart(3)}${verdict}`,
    );
  }

  // The pressure window is over: from here every render pdf.js is asked for is a real one.
  // KEEP_BLANK=1 leaves it on instead, which is how a page that is GENUINELY blank looks from
  // the reader's side — the case the bounded re-render must settle on rather than spin.
  const keepBlank = process.env.KEEP_BLANK === "1";
  if (!keepBlank)
    await page.evaluate(() => {
      window.__blankRenders = 0;
    });
  console.log(
    keepBlank
      ? `\ninjection LEFT ON — these pages are permanently blank; the bound must settle`
      : `\ninjection now INERT — reading forward; a recovered reader draws ink again`,
  );

  const turn = () =>
    page.evaluate(() => {
      const scroller = [...document.querySelectorAll("div")].find(
        (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
      );
      if (scroller) scroller.scrollBy({ left: scroller.clientWidth, behavior: "auto" });
    });

  const white = [];
  for (let i = 1; i <= PAGES; i++) {
    const s = await shown(page);
    const verdict = s.ink < 0.005 ? "  <-- BLANK ON SCREEN" : "";
    console.log(
      `  page ${String(s.onScreen).padStart(2)}  ${s.kind.padEnd(11)} ink=${s.ink.toFixed(4)}${verdict}`,
    );
    if (s.ink < 0.005) white.push(s.onScreen);
    await turn();
    await page.waitForTimeout(2500);
  }

  console.log(`\nblank pages AFTER the failure passed: [${white.join(",")}] (count ${white.length})`);

  // SECOND PASS. A page that drew white while the pressure was on may already have been
  // accepted and left on screen — the retries are bounded. What must NOT happen is that it is
  // stuck there: nothing white is cached, so coming back to the page is a fresh render and a
  // fresh chance. Read the whole score again and see which pages are still empty.
  console.log(`\nback to the start, reading it a second time…`);
  await page.evaluate(() => {
    const scroller = [...document.querySelectorAll("div")].find(
      (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
    );
    if (scroller) scroller.scrollTo({ left: 0, behavior: "auto" });
  });
  await page.waitForTimeout(3000);

  const white2 = [];
  for (let i = 1; i <= PAGES; i++) {
    const s = await shown(page);
    const verdict = s.ink < 0.005 ? "  <-- STILL BLANK" : "";
    console.log(
      `  page ${String(s.onScreen).padStart(2)}  ${s.kind.padEnd(11)} ink=${s.ink.toFixed(4)}${verdict}`,
    );
    if (s.ink < 0.005) white2.push(s.onScreen);
    await turn();
    await page.waitForTimeout(2500);
  }
  console.log(`\nblank on the SECOND read: [${white2.join(",")}] (count ${white2.length})`);

  const cached2 = await cacheReport(page);
  const whiteCached = cached2.filter((c) => c.ink < 0.005).map((c) => c.n);
  console.log(
    `page cache now holds ${cached2.length} pages; white copies banked: [${whiteCached.join(",")}]`,
  );
  console.log(`\nreader warnings (bound check):`);
  for (const [k, v] of warns) console.log(`  ${String(v).padStart(4)}x  ${k}`);
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
