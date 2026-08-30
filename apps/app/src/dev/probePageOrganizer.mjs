/**
 * DEV PROBE — the page organizer, end to end, over the real reader.
 *
 *   npx vite --port 5251 --strictPort           # from apps/app
 *   node src/dev/probePageOrganizer.mjs [webkit|chromium] [outDir]
 *
 * WHY IT EXISTS: there is no jsdom here, so only the arithmetic (`pagePlan.ts`, `copyMarks.ts`,
 * `resolveExportPlan`) can be asserted in vitest. What this proves that a unit test cannot,
 * in the phone's engine:
 *   • the organizer's shape — Select is a mode, the duplicate chooser, crop on a selection,
 *     Done asks "Save changes?" — and that opening it raises no export sheet;
 *   • "Save" makes the READER show the arrangement — judged on the PIXELS of its pages AND of
 *     the filmstrip's tiles, against fingerprints taken before anything was touched. Counting
 *     pages is not enough: the bug this was written after had the right count and the wrong
 *     pictures in the strip (3, 4, 5, 6, 5, 6 after "restore original");
 *   • marks stay on the music they were drawn on; a duplicate made "without annotations" is a
 *     clean surface over the same page; bookmarks follow their page;
 *   • Export PDF exports the sheet AS ARRANGED, with and without the marks, and a crop cuts
 *     the page in the file — all asserted on the bytes that come out;
 *   • the arrangement survives a cold open; Restore original puts every page back, pictures
 *     included, and the organizer re-bases on the restored sheet;
 *   • "Save as a copy" lands a new Library document with re-anchored marks.
 * Prints one `ok`/`FAIL` line per check and exits non-zero on any FAIL.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const OUT = process.argv[3] ?? "/tmp/page-organizer";
const PORT = process.env.PORT ?? 5251;
const PAGES = 6;

mkdirSync(OUT, { recursive: true });

const ok = (m) => console.log(`ok   ${m}`);
const fail = (m) => {
  console.log(`FAIL ${m}`);
  process.exitCode = 1;
};
const assert = (c, m) => (c ? ok(m) : fail(m));

const browser = await engine.launch();
const page = await browser.newPage({
  viewport: { width: 430, height: 860 },
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
await page.addInitScript(() => {
  // Force the download branch of shareOrSaveFile, so playwright can catch the file.
  Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
});
page.on("dialog", (d) => void d.accept("Probe copy"));
page.on("pageerror", (e) => fail(`page error: ${e.message?.slice(0, 200)}`));
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") consoleErrors.push(m.text().slice(0, 160));
});

await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}&px=900`);
await page.waitForFunction(() => window.__harness?.ready === true, null, { timeout: 60_000 });
await page.waitForSelector("div[data-page]", { timeout: 60_000 });

// --- helpers ------------------------------------------------------------------------------

const chromeUp = () =>
  page.evaluate(() => {
    const b = document.querySelector('[aria-label="Reader settings"]');
    if (!b) return false;
    const r = b.getBoundingClientRect();
    // Clamped into the viewport: with bookmarks on the score the ⚙ sits flush against the right
    // edge of a 430px phone, its centre a few px past it, and `elementFromPoint` there is null.
    const el = document.elementFromPoint(Math.min(r.x + r.width / 2, innerWidth - 3), Math.min(r.y + r.height / 2, innerHeight - 3));
    return !!el && (el === b || b.contains(el));
  });
const openMenu = async () => {
  for (let i = 0; i < 8 && !(await chromeUp()); i++) {
    await page.mouse.click(215, 430);
    await page.waitForTimeout(350);
  }
  if (!(await chromeUp())) throw new Error("could not bring the reader chrome back up");
  await page.click('[aria-label="Reader settings"]');
  await page.waitForTimeout(400);
};
const openOrganizer = async () => {
  await openMenu();
  await page.click("text=Organize pages…");
  await page.waitForSelector(tileSel(1), { timeout: 20_000 });
  await page.waitForTimeout(300);
};
const tileSel = (n) => `[role="button"][aria-label="Page ${n}"]`;
const tiles = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="button"][aria-label^="Page "]')].map((b) => ({
      pressed: b.getAttribute("aria-pressed"),
      thumb: !!b.querySelector("img"),
      cropped: !!b.querySelector('[aria-label="cropped"]'),
    })),
  );
const allTilesIn = (n) =>
  page.waitForFunction((want) => document.querySelectorAll('[role="button"][aria-label^="Page "] img').length >= want, n, {
    timeout: 60_000,
  });
const buttonText = (re) =>
  page.evaluate((src) => {
    const r = new RegExp(src);
    return [...document.querySelectorAll("button")].find((b) => r.test(b.textContent ?? ""))?.textContent ?? null;
  }, re.source);
const clickButton = async (re) => {
  const t = await buttonText(re);
  if (t === null) throw new Error(`no button matching ${re}`);
  await page.click(`button:has-text("${t}")`);
};
const dialogUp = (label) => page.locator(`[role="dialog"][aria-label="${label}"]`).count();
/** Done → "Save changes?" → Save. */
const doneAndSave = async () => {
  await page.click('button[aria-label="Done"]');
  await page.waitForSelector('[role="dialog"][aria-label="Save changes"]', { timeout: 10_000 });
  await clickButton(/^Save$/);
  await page.waitForFunction(() => document.querySelectorAll('[role="button"][aria-label^="Page "]').length === 0, null, { timeout: 10_000 });
};

/**
 * WHICH FILE PAGE IS THIS PICTURE? Read straight off the page: the harness scan draws a tally
 * of `n` heavy squares along the bottom margin of file page `n` (see `scanPdf.ts`), so counting
 * the dark runs across that band IS the page number — whichever path drew the picture (a
 * pdf.js render, a raster-derived thumbnail, a full canvas), at whatever size. A fingerprint
 * could not do this: the pages' music is near-identical by design, and the two thumbnail paths
 * differ by more than the pages do. `null` for a page with no picture yet, `"?"` when no tally
 * can be read (a page cropped away from its bottom edge, or a picture not yet decoded).
 */
const readPages = () =>
  page.evaluate(async () => {
    const tally = async (el) => {
      try {
        if (el instanceof HTMLImageElement) {
          if (!el.complete) await el.decode().catch(() => {});
          if (!el.naturalWidth) return "?";
        } else if (!el.width || !el.height) return "?";
        const W = 240;
        const H = 320;
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        const ctx = c.getContext("2d");
        ctx.drawImage(el, 0, 0, W, H);
        // The squares sit at 94%..100% of the page height; sample the row through their middle.
        const y = Math.round(H * 0.965);
        const d = ctx.getImageData(0, y, W, 1).data;
        let runs = 0;
        let inDark = false;
        for (let x = Math.round(W * 0.05); x < Math.round(W * 0.95); x++) {
          const dark = (d[x * 4] + d[x * 4 + 1] + d[x * 4 + 2]) / 3 < 110;
          if (dark && !inDark) runs++;
          inDark = dark;
        }
        return runs >= 1 && runs <= 12 ? runs : "?";
      } catch {
        return "?";
      }
    };
    const pages = [];
    for (const w of document.querySelectorAll("div[data-page]")) {
      const el = w.querySelector("img, canvas");
      pages.push(el ? await tally(el) : null);
    }
    const strip = [];
    for (const b of document.querySelectorAll('button[aria-label^="Page "]')) {
      const img = b.querySelector("img");
      strip.push(img ? await tally(img) : null);
    }
    return { pages, strip };
  });
/** The file pages the reader's rendered pages and the strip's tiles show, in display order. */
const shown = async () => {
  const out = await readPages();
  if (out.strip.includes("?") || out.pages.includes("?")) await dumpPictures(`${OUT}/unreadable-${Date.now()}`);
  return out;
};
/** Every strip tile and page picture as a PNG, plus its natural size — for reading a "?". */
const dumpPictures = async (prefix) => {
  const pics = await page.evaluate(() => {
    const grab = (el) => {
      const c = document.createElement("canvas");
      const w = el instanceof HTMLImageElement ? el.naturalWidth : el.width;
      const h = el instanceof HTMLImageElement ? el.naturalHeight : el.height;
      if (!w || !h) return { size: `${w}x${h}`, png: null };
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(el, 0, 0);
      return { size: `${w}x${h}`, complete: el instanceof HTMLImageElement ? el.complete : true, png: c.toDataURL("image/png") };
    };
    return {
      strip: [...document.querySelectorAll('button[aria-label^="Page "] img')].map(grab),
      pages: [...document.querySelectorAll("div[data-page]")].map((w) => (w.querySelector("img, canvas") ? grab(w.querySelector("img, canvas")) : null)),
    };
  });
  const { writeFileSync } = await import("node:fs");
  pics.strip.forEach((p, i) => {
    console.log(`     strip tile ${i + 1}: ${p.size} complete=${p.complete}`);
    if (p.png) writeFileSync(`${prefix}-strip-${i + 1}.png`, Buffer.from(p.png.split(",")[1], "base64"));
  });
  pics.pages.forEach((p, i) => p?.png && writeFileSync(`${prefix}-page-${i + 1}.png`, Buffer.from(p.png.split(",")[1], "base64")));
};
/** Every rendered picture must show the expected file page; unrendered ones are skipped. */
const matches = (got, want) => got.every((p, i) => p === null || p === want[i]) && got.some((p) => p !== null);
const allMarks = () =>
  page.evaluate(async () => {
    const md = await import("/src/library/annot/markDoc.ts");
    return md.useAnnot.getState().history.present.marks.map((m) => [m.id, m.anchor.page]);
  });
const inkOn = (n) =>
  page.evaluate((display) => {
    const w = document.querySelector(`div[data-page="${display}"]`);
    if (!w) return -1;
    // Every overlay carries one EMPTY live-stroke path; count only paths that draw something.
    return [...w.querySelectorAll("svg path")].filter((p) => (p.getAttribute("d") ?? "").length > 0).length;
  }, n);
const storedPlan = () =>
  page.evaluate(() => {
    const raw = localStorage.getItem("tentacle.pageplan.harness-scan");
    return raw ? JSON.parse(raw).pages.map((p) => p.src) : null;
  });
const bookmarks = () =>
  page.evaluate(async () => (await import("/src/library/bookmarks.ts")).useBookmarks.getState().pages);
const seedInk = (pageIdx, id) =>
  page.evaluate(
    async ([idx, markId]) => {
      const md = await import("/src/library/annot/markDoc.ts");
      md.useAnnot.getState().apply((doc) =>
        md.addMark(doc, {
          id: markId,
          kind: "ink",
          tool: "pen",
          anchor: { kind: "pixel", page: idx, x: 0.2, y: 0.3 },
          layer: "student",
          at: Date.now(),
          color: "#c0201a",
          width: 0.004,
          points: [
            { x: 0, y: 0 },
            { x: 0.25, y: 0.06 },
            { x: 0.45, y: -0.04 },
          ],
        }),
      );
    },
    [pageIdx, id],
  );

/** Every page image's JPEG bytes, in file order, sliced straight out of the PDF. */
const jpegStreams = (buf) => {
  const t = buf.toString("latin1");
  const out = [];
  const re = /\/Subtype \/Image [^>]*\/Length (\d+) >>\nstream\n/g;
  for (let m; (m = re.exec(t)); ) out.push(buf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1])));
  return out;
};
const redPixels = (src) =>
  page.evaluate(async (s) => {
    const img = new Image();
    img.src = s;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 120 && d[i] - d[i + 1] > 50 && d[i] - d[i + 2] > 50) red++;
    const out = { red, w: c.width, h: c.height };
    c.width = 0;
    c.height = 0;
    return out;
  }, src);
const pagesInFile = async (buf) => {
  const out = [];
  for (const j of jpegStreams(buf)) out.push(await redPixels(`data:image/jpeg;base64,${j.toString("base64")}`));
  return out;
};
const pageCountInFile = (buf) => Number(/\/Type \/Pages \/Count (\d+)/.exec(buf.toString("latin1"))?.[1]);
/** ⚙ → Export PDF… → the sheet; flip the switch to `marks`; catch the file. */
const exportSheet = async (marks) => {
  await openMenu();
  await page.click("text=Export PDF…");
  await page.waitForSelector('[role="dialog"][aria-label="Export PDF"]', { timeout: 20_000 });
  const sw = page.locator('[role="switch"][aria-label="Include annotations"]');
  if ((await sw.count()) === 1 && (await sw.getAttribute("aria-checked")) !== String(marks)) await sw.click();
  const dl = page.waitForEvent("download", { timeout: 40_000 }).catch(() => null);
  await clickButton(/^Export \d+ pages?$/);
  const file = await dl;
  if (!file) {
    const state = await page.evaluate(() => ({
      sheet: document.querySelector('[role="dialog"][aria-label="Export PDF"]')?.textContent ?? "(sheet gone)",
      note: [...document.querySelectorAll("p")].map((p) => p.textContent).filter((t) => /PDF|export|Export/i.test(t ?? "")),
    }));
    throw new Error(`export produced no file — sheet: ${state.sheet} — notes: ${JSON.stringify(state.note)} — console: ${consoleErrors.slice(-5).join(" | ")}`);
  }
  const path = `${OUT}/${file.suggestedFilename()}`;
  await file.saveAs(path);
  await page.waitForTimeout(500);
  return { name: file.suggestedFilename(), bytes: readFileSync(path) };
};

// --- 0. baseline: what every page of the FILE looks like -------------------------------------

// Let the reader settle (its chrome auto-hides at 3s), then wake the strip and let its six tiles
// land: they are the reference pictures for the whole run. A blind click here would HIDE the
// chrome if it were still up, so the wake goes through the same ⚙-is-hittable loop as the menu.
await page.waitForTimeout(3500);
const wakeStrip = async (want) => {
  for (let i = 0; i < 8 && !(await chromeUp()); i++) {
    await page.mouse.click(215, 430);
    await page.waitForTimeout(350);
  }
  await page.waitForFunction((n) => document.querySelectorAll('button[aria-label^="Page "] img').length >= n, want, { timeout: 60_000 });
  await page.waitForTimeout(800);
};
await wakeStrip(PAGES);
// Prove the page reader on the untouched sheet first: every strip tile and every rendered page
// must read as its own number — from BOTH thumbnail paths (the reader's own rasters feed the
// tiles near the current page, pdf.js the rest), which is why the run pages to the end and back.
{
  let s = await shown();
  assert(s.strip.length === PAGES && s.strip.every((p, i) => p === i + 1), `the strip's tiles read as pages 1..6: ${s.strip.join(",")}`);
  assert(matches(s.pages, [1, 2, 3, 4, 5, 6]), `the reader's rendered pages read as their own numbers: ${s.pages.join(",")}`);
  for (const n of [6, 1]) {
    // A programmatic click: the strip auto-hides with the chrome (pointer-events: none) a few
    // seconds after it is woken, and a hit-tested click then lands on the sheet instead.
    await page.evaluate((sel) => document.querySelector(sel)?.click(), `button[aria-label="Page ${n}"]`);
    await page.waitForTimeout(2500);
    s = await shown();
    assert(matches(s.pages, [1, 2, 3, 4, 5, 6]), `…after paging to ${n}: ${s.pages.join(",")}`);
  }
}
// Export works BEFORE anything is arranged — so a hang later is the arrangement's doing.
{
  const { name, bytes } = await exportSheet(true);
  assert(name.endsWith("-marked.pdf") && pageCountInFile(bytes) === PAGES, `export of the unarranged sheet: ${pageCountInFile(bytes)} pages, ${name}`);
}
await seedInk(1, "ink-p2"); // page 2 of the file
await seedInk(4, "ink-p5"); // page 5 of the file
await page.waitForTimeout(400);
await page.evaluate(async () => {
  const b = await import("/src/library/bookmarks.ts");
  b.useBookmarks.getState().toggle(2);
  b.useBookmarks.getState().toggle(3);
});
assert(JSON.stringify(await bookmarks()) === "[2,3]", "bookmarked pages 2 and 3");

// --- 1. the organizer's shape ------------------------------------------------------------------

await openMenu();
assert((await buttonText(/^Crop page/)) === null, "no separate 'Crop page' row in the ⚙ menu");
await page.click("text=Organize pages…");
await page.waitForSelector(tileSel(1), { timeout: 20_000 });
await allTilesIn(PAGES);
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/1-organizer.png` });
{
  const t = await tiles();
  assert(t.length === PAGES && t.every((x) => x.thumb), `organizer shows ${t.length} tiles with thumbnails`);
  assert(t.every((x) => x.pressed === null), "tiles are not selectable while browsing");
  assert((await dialogUp("Export PDF")) === 0, "opening the organizer raises NO export sheet");
  assert((await buttonText(/Export|Save/)) === null, "no export or save buttons along the bottom");
  assert((await buttonText(/^Restore original$/)) === null, "no 'Restore original' on a sheet never arranged");
  const r2 = await redPixels(await page.evaluate((s) => document.querySelector(`${s} img`).getAttribute("src"), tileSel(2)));
  assert(r2.red > 0, `tiles carry the marks (page 2: ${r2.red} red px)`);
}

// Duplicate a marked page: the chooser, both answers.
await page.click('[aria-label="Select pages"]');
{
  const t = await tiles();
  assert(t.every((x) => x.pressed === "false"), "Select mode: every tile becomes a selectable control");
  assert((await buttonText(/^Duplicate$/)) !== null && (await buttonText(/^Delete$/)) !== null && (await buttonText(/^Crop$/)) !== null, "Select mode shows Duplicate / Delete / Crop");
}
await page.click(tileSel(2));
await clickButton(/^Duplicate \(1\)$/);
await page.waitForSelector('[role="dialog"][aria-label="Duplicate pages"]', { timeout: 10_000 });
assert(true, "duplicating a marked page asks with or without annotations");
await clickButton(/^Without annotations$/);
await page.waitForTimeout(200);
await allTilesIn(PAGES + 1);
{
  const a = await redPixels(await page.evaluate((s) => document.querySelector(`${s} img`).getAttribute("src"), tileSel(2)));
  const b = await redPixels(await page.evaluate((s) => document.querySelector(`${s} img`).getAttribute("src"), tileSel(3)));
  assert(a.red > 0 && b.red === 0, `the clean copy's tile has no ink (${a.red} → ${b.red} red px)`);
  assert((await buttonText(/^Reset$/)) !== null, "Reset appears once something changed");
}
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(5)); // unmarked
await clickButton(/^Duplicate \(1\)$/);
await page.waitForTimeout(300);
assert((await dialogUp("Duplicate pages")) === 0 && (await tiles()).length === PAGES + 2, "an unmarked page duplicates without a question");
await clickButton(/^Reset$/);
await page.waitForTimeout(200);
assert((await tiles()).length === PAGES, "Reset puts the gallery back");

// --- 2. KEN'S SEQUENCE: delete pages 1 and 2, Done → Save --------------------------------------

await page.click('[aria-label="Select pages"]');
await page.click(tileSel(1));
await page.click(tileSel(2));
await clickButton(/^Delete \(2\)$/);
await page.waitForTimeout(200);
await page.click('button[aria-label="Done"]');
await page.waitForSelector('[role="dialog"][aria-label="Save changes"]', { timeout: 10_000 });
await page.screenshot({ path: `${OUT}/2-save-changes.png` });
assert((await buttonText(/^Save$/)) !== null && (await buttonText(/^Save as a copy$/)) !== null && (await buttonText(/^Discard changes$/)) !== null, "Done asks: Save / Save as a copy / Discard");
await clickButton(/^Keep editing$/);
await page.waitForTimeout(150);
assert((await dialogUp("Save changes")) === 0 && (await tiles()).length === PAGES - 2, "Keep editing goes back to the gallery, changes intact");
await doneAndSave();
await page.waitForTimeout(5000); // the re-decode and the rebuild
await wakeStrip(PAGES - 2);
await page.screenshot({ path: `${OUT}/3-after-delete.png` });
{
  const s = await shown();
  assert(s.pages.length === PAGES - 2, `the reader has ${s.pages.length} pages`);
  assert(matches(s.pages, [3, 4, 5, 6]), `the reader's pages ARE file pages 3,4,5,6: ${s.pages.join(",")}`);
  assert(matches(s.strip, [3, 4, 5, 6]), `the filmstrip's tiles are file pages 3,4,5,6: ${s.strip.join(",")}`);
  assert(JSON.stringify(await storedPlan()) === "[3,4,5,6]", `stored: ${JSON.stringify(await storedPlan())}`);
  assert(JSON.stringify(await allMarks()) === JSON.stringify([["ink-p2", 1], ["ink-p5", 4]]), "the marks are untouched, still on the pages of the FILE");
  assert((await inkOn(3)) > 0 && (await inkOn(1)) === 0, "the stroke drawn on file page 5 is on display page 3, and page 1 (file 3) is clean");
  assert(JSON.stringify(await bookmarks()) === "[1]", `bookmarks: page 2's was deleted with it, page 3's is now page 1: ${JSON.stringify(await bookmarks())}`);
  assert((await page.locator("text=this sheet is now 4 pages").count()) > 0, "the reader's note says the sheet is now 4 pages");
}

// --- 3. Export PDF: the sheet AS ARRANGED, with and without the marks ---------------------------

{
  const { name, bytes } = await exportSheet(true);
  const pages = await pagesInFile(bytes);
  assert(name.endsWith("-marked.pdf") && pageCountInFile(bytes) === PAGES - 2, `marked export has ${pageCountInFile(bytes)} pages: ${name}`);
  assert(pages[2].red > 0 && pages[0].red === 0 && pages[1].red === 0 && pages[3].red === 0, `ink on page 3 of the file only (file 5): ${pages.map((p) => p.red).join(",")}`);
}
{
  const { name, bytes } = await exportSheet(false);
  const pages = await pagesInFile(bytes);
  assert(name.endsWith("-pages.pdf") && pages.every((p) => p.red === 0), `clean export has no ink: ${pages.map((p) => p.red).join(",")}`);
}

// --- 4. crop on the arranged sheet, and a duplicate that is two surfaces over one page -------------

await openOrganizer();
assert((await buttonText(/^Restore original$/)) !== null, "an arranged sheet offers 'Restore original'");
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(2)); // file page 4
await clickButton(/^Crop \(1\)$/);
await page.waitForSelector("[data-crop-box]", { timeout: 20_000 });
await page.waitForTimeout(600);
{
  const h = await page.evaluate(() => {
    const r = document.querySelector('[data-crop-handle="se"]').getBoundingClientRect();
    const box = document.querySelector("[data-crop-box]").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, box };
  });
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x - h.box.width * 0.25, h.y - h.box.height * 0.25, { steps: 6 });
  await page.mouse.move(h.x - h.box.width * 0.5, h.y - h.box.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const box = await page.evaluate(() => {
    const b = document.querySelector("[data-crop-box]").getBoundingClientRect();
    const f = b.width;
    return { w: f, frame: document.querySelector("[data-crop-box]").parentElement.getBoundingClientRect().width };
  });
  assert(box.w < box.frame * 0.6, `crop box keeps ~${Math.round((box.w / box.frame) * 100)}% of the page width`);
  await clickButton(/^Apply$/);
  await page.waitForTimeout(200);
  assert((await tiles())[1].cropped, "the cropped tile is badged ✂");
}
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(3)); // file page 5, the marked one
await clickButton(/^Duplicate \(1\)$/);
await page.waitForSelector('[role="dialog"][aria-label="Duplicate pages"]', { timeout: 10_000 });
await clickButton(/^Without annotations$/);
await page.waitForTimeout(200);
await doneAndSave();
await page.waitForTimeout(5000);
await wakeStrip(5);
await page.screenshot({ path: `${OUT}/4-cropped-arranged.png` });
{
  assert(JSON.stringify(await storedPlan()) === "[3,4,5,5,6]", `stored: ${JSON.stringify(await storedPlan())}`);
  const s = await shown();
  // The cropped page (display 2) is a different picture now; every other page must still match.
  assert(s.pages.length === 5 && s.pages.every((p, i) => i === 1 || p === null || p === [3, 4, 5, 5, 6][i]), `reader pages: ${s.pages.join(",")}`);
  assert(s.strip.every((p, i) => i === 1 || p === null || p === [3, 4, 5, 5, 6][i]), `strip tiles: ${s.strip.join(",")}`);
  const wrap = await page.evaluate(() => {
    const w = [...document.querySelectorAll("div[data-page]")].map((el) => el.getBoundingClientRect());
    return { cropped: w[1].width / w[1].height, plain: w[0].width / w[0].height };
  });
  assert(Math.abs(wrap.cropped - wrap.plain) < 0.02, "a page cropped to half its width AND height keeps the page's aspect on screen");
  assert((await inkOn(3)) > 0 && (await inkOn(4)) === 0, `the marked copy has ink and the clean copy has none (${await inkOn(3)} vs ${await inkOn(4)})`);
  const { bytes } = await exportSheet(true);
  const pages = await pagesInFile(bytes);
  assert(pages[1].w < pages[0].w * 0.6 && pages[1].h < pages[0].h * 0.6, `the crop cuts page 2 in the file: ${pages[1].w}×${pages[1].h} vs ${pages[0].w}×${pages[0].h}`);
  assert(pages[2].red > 0 && pages[3].red === 0, "in the file too, one copy is marked and one is clean");
}

// --- 5. the arrangement survives a cold open ---------------------------------------------------

await page.evaluate(() => window.__coldOpen?.());
await page.waitForTimeout(5000);
await wakeStrip(5);
{
  const s = await shown();
  assert(s.pages.length === 5 && s.pages.every((p, i) => i === 1 || p === null || p === [3, 4, 5, 5, 6][i]), `after a cold open the reader still shows the arrangement: ${s.pages.join(",")}`);
  assert((await inkOn(3)) > 0, "…with the ink where it was");
}

// --- 6. Save as a copy -----------------------------------------------------------------------

await openOrganizer();
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(5)); // file page 6
await clickButton(/^Delete \(1\)$/);
await page.click('button[aria-label="Done"]');
await page.waitForSelector('[role="dialog"][aria-label="Save changes"]', { timeout: 10_000 });
await clickButton(/^Save as a copy$/);
await page.waitForFunction(() => document.querySelectorAll('[role="button"][aria-label^="Page "]').length === 0, null, { timeout: 120_000 });
{
  const copy = await page.evaluate(async () => {
    const { useImports } = await import("/src/state/useImports.ts");
    const md = await import("/src/library/annot/markDoc.ts");
    const row = useImports.getState().list.find((d) => d.id !== "harness-scan");
    if (!row) return null;
    const doc = await md.loadDoc(row.id);
    return { title: row.title, pageCount: row.pageCount, marks: doc.marks.map((m) => [m.id, m.anchor.page]) };
  });
  assert(copy?.title === "Probe copy" && copy?.pageCount === 4, `a copy landed in the Library: "${copy?.title}", ${copy?.pageCount} pages`);
  // Copy pages: file 3, 4(cropped), 5, 5-clean. Only file 5's mark survives, on copy page 3.
  assert(JSON.stringify(copy?.marks) === JSON.stringify([["ink-p5@2", 2]]), `the copy's marks are re-anchored: ${JSON.stringify(copy?.marks)}`);
  assert(JSON.stringify(await storedPlan()) === "[3,4,5,5,6]", "…and THIS sheet's arrangement is untouched by saving a copy");
}

// --- 7. Restore original: every page back, pictures included --------------------------------------

await openOrganizer();
await clickButton(/^Restore original$/);
await page.waitForTimeout(800);
assert((await tiles()).length === PAGES, `the organizer re-bases on the restored sheet: ${(await tiles()).length} tiles`);
assert((await buttonText(/^Restore original$/)) === null && (await buttonText(/^Reset$/)) === null, "…with nothing left to reset or restore");
await page.click('button[aria-label="Done"]');
await page.waitForTimeout(5000);
await wakeStrip(PAGES);
await page.screenshot({ path: `${OUT}/5-restored.png` });
{
  const s = await shown();
  assert(s.pages.length === PAGES, `the reader has all ${s.pages.length} pages again`);
  assert(matches(s.pages, [1, 2, 3, 4, 5, 6]), `the reader's pages are file pages 1..6 again: ${s.pages.join(",")}`);
  assert(s.strip.length === PAGES && matches(s.strip, [1, 2, 3, 4, 5, 6]), `the filmstrip's tiles are file pages 1..6 again: ${s.strip.join(",")}`);
  assert((await storedPlan()) === null, "the stored arrangement is gone, not merely emptied");
  assert(JSON.stringify(await allMarks()) === JSON.stringify([["ink-p2", 1], ["ink-p5", 4]]), "the marks came through every arrangement untouched");
  assert((await inkOn(2)) > 0 && (await inkOn(5)) > 0, "…and are back on display pages 2 and 5");
}

// --- 8. Done with nothing changed just closes ------------------------------------------------------
await openOrganizer();
await page.click('button[aria-label="Done"]');
await page.waitForTimeout(300);
assert((await dialogUp("Save changes")) === 0 && (await page.locator(tileSel(1)).count()) === 0, "Done with nothing changed closes without asking");

await browser.close();
console.log(process.exitCode ? "PROBE FAILED" : "PROBE PASSED");
