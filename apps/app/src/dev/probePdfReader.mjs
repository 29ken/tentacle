/**
 * DEV PROBE — drive the PdfReader harness and report what each page's host actually holds.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probePdfReader.mjs webkit 40 30
 *
 * WHY IT EXISTS: there is no jsdom in this project, so nothing about the reader's behaviour —
 * whether a page ever gets pixels, whether the filmstrip ever fills, whether reopening reads
 * the page store — can be asserted in vitest. Only the pure arithmetic can (readerWindow.ts,
 * thumbs.ts). This drives the real component in a real engine and prints, per sample, what is
 * ON SCREEN and what state the reader is in.
 *
 * Use `webkit`: it is the engine inside the iPad/iPhone's WKWebView. It found the blank-page
 * bug this file was written for — settle on a page the prerender walk had banked, watch the
 * disk read come back empty, and watch the page stay blank for ever because nothing re-ran the
 * planner.
 */
// node src/dev/probePdfReader.mjs [webkit|chromium] [pages] [seconds]
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PAGES = Number(process.argv[3] ?? 12);
const SECS = Number(process.argv[4] ?? 45);

const snapshot = () => {
  const wrappers = [...document.querySelectorAll("[data-page][data-cssw]")];
  const scroller = [...document.querySelectorAll("div")].find(
    (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
  );
  const onScreen = scroller
    ? Math.round(scroller.scrollLeft / (scroller.clientWidth || 1)) + 1
    : -1;
  const pages = wrappers.map((w) => {
    const n = Number(w.dataset.page);
    const cHost = w.firstElementChild;
    const c = cHost?.querySelector("canvas");
    const img = cHost?.querySelector("img");
    return {
      n,
      canvas: c ? `${c.width}x${c.height}${c.dataset.ph === "1" ? " ph" : ""}` : null,
      img: img ? `${img.naturalWidth}x${img.naturalHeight} complete=${img.complete}` : null,
      empty: !c && !img,
    };
  });
  const tiles = [...document.querySelectorAll('button[aria-label^="Page "]')].map((t) => {
    const img = t.querySelector("img");
    return { n: Number(t.getAttribute("aria-label").slice(5)), img: img ? `${img.naturalWidth}` : null };
  });
  return { pages, tiles, onScreen, r: window.__reader ?? null };
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: engine === chromium,
  });
  const page = await ctx.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));

  const visit = async (label) => {
    const t0 = Date.now();
    logs.push(`--------- ${label} ---------`);
    await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}`, {
      waitUntil: "domcontentloaded",
    });
    // wait for the reader to build its wrappers
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
      timeout: 120000,
    });
    const marks = [];
    const mark = async (note) => {
      const s = await page.evaluate(snapshot);
      marks.push({ t: Math.round((Date.now() - t0) / 1000), note, ...s });
    };
    const turn = (n = 1) =>
      page.evaluate((k) => {
        const scroller = [...document.querySelectorAll("div")].find(
          (d) => d.scrollWidth > d.clientWidth + 10 && d.querySelector("[data-cssw]"),
        );
        if (scroller) scroller.scrollBy({ left: scroller.clientWidth * k, behavior: "auto" });
      }, n);
    const tap = () =>
      page.mouse.click(207, 300).catch(() => {});

    await page.waitForTimeout(4000);
    await mark("settled");
    // FAST flicking, the way a reader hunting for a movement does — no waiting for rest.
    for (let i = 0; i < 12; i++) {
      await turn(1);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(3000);
    await mark("after fast flick + rest");
    // Jump far, then back — the LRU/budget path.
    await turn(20);
    await page.waitForTimeout(3000);
    await mark("after far jump + rest");
    await turn(-15);
    await page.waitForTimeout(3000);
    await mark("after jump back + rest");
    await tap();
    await page.waitForTimeout(2000);
    await mark("chrome shown");
    while ((Date.now() - t0) / 1000 < SECS) {
      await tap();
      await page.waitForTimeout(2500);
      await mark("idle");
    }
    console.log(`\n===== ${label} =====`);
    for (const m of marks) {
      const painted = m.pages.filter((p) => p.canvas || p.img).length;
      const blank = m.pages.filter((p) => p.empty).map((p) => p.n);
      const brokenImgs = m.pages
        .filter((p) => p.img && p.img.startsWith("0x0"))
        .map((p) => p.n);
      const tiles = m.tiles.filter((t) => t.img && t.img !== "0").length;
      const cur = m.pages.find((p) => p.n === m.onScreen);
      console.log(
        `t=${m.t}s [${m.note}] onScreen=${m.onScreen} ${cur ? (cur.empty ? "BLANK" : cur.canvas ? "canvas" : "img") : "?"}` +
          ` painted=${painted}/${m.pages.length} tiles=${tiles}/${m.tiles.length}` +
          ` blank=[${blank.join(",")}] brokenImg=[${brokenImgs.join(",")}]`,
      );
      console.log("    ", JSON.stringify(m.r));
    }
    const last = marks[marks.length - 1];
    console.log("last per-page:", JSON.stringify(last.pages));
    console.log("last tiles:", JSON.stringify(last.tiles));
  };

  await visit("FIRST OPEN");
  await visit("SECOND OPEN (reload — should hit the page store)");

  console.log("\n===== console (in order) =====");
  for (const l of logs) console.log(l.slice(0, 240));

  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
