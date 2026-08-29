/**
 * DEV PROBE — the page organizer end to end, over the real reader: marked tiles, Select mode,
 * delete / duplicate / crop, Export PDF (with and without the marks) and Save copy (with the
 * marks carried over as marks).
 *
 *   npx vite --port 5251 --strictPort           # from apps/app
 *   node src/dev/probePageOrganizer.mjs [webkit|chromium] [outDir]
 *
 * WHY IT EXISTS: there is no jsdom here, so only the arithmetic (`resolveExportPlan`,
 * `marksForCopy`) can be asserted in vitest. What this proves that a unit test cannot: the
 * organizer opens over the reader with the MARKS on its tiles; selecting is a mode; deleting
 * and duplicating change the arrangement; the export sheet's switch strips the ink from the
 * tiles and from the file; a crop cuts the page in the file; and a saved copy lands in the
 * Library with its marks re-anchored to the new pages. Every claim is checked on the BYTES
 * that come out — page JPEGs are sliced out of the PDF and decoded in-page to count red
 * pixels — or on the stores the app reads from.
 *
 * `navigator.share` is removed before the app loads so `shareOrSaveFile` takes its download
 * branch and playwright can catch the file. `window.prompt` (the copy's name) is answered by
 * a dialog handler. Prints one `ok`/`FAIL` line per check and exits non-zero on any FAIL.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const OUT = process.argv[3] ?? "/tmp/page-organizer";
const PORT = process.env.PORT ?? 5251;
const PAGES = 6;
/**
 * How many pages the arrangement holds once section 2 has finished with it. Source pages, in
 * order: 2, 2, 2-clean, 3, 4, 5, 6 — page 1 deleted, page 2 duplicated twice (once keeping its
 * ink, once clean), so ink lands on output pages 1, 2 and 6 and nowhere else.
 */
const ARRANGED = PAGES + 1;
/** Output pages (0-based) that must carry ink once the arrangement is built. */
const INKED = [0, 1, 5];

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
  // Force the download branch of shareOrSaveFile — see the header.
  Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
});
page.on("dialog", (d) => void d.accept("Probe copy"));

await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}&px=900`);
await page.waitForFunction(() => window.__harness?.ready === true, null, { timeout: 60_000 });
await page.waitForSelector("[data-page]", { timeout: 60_000 });
await page.waitForTimeout(2500);

// Put real ink on pages 2 and 5 (0-based anchors 1 and 4), through the same store the pen
// writes to — so `markedPages`, the tiles and the export all see it.
const seeded = await page.evaluate(async () => {
  const md = await import("/src/library/annot/markDoc.ts");
  const ink = (pageIdx, id) => ({
    id,
    kind: "ink",
    tool: "pen",
    anchor: { kind: "pixel", page: pageIdx, x: 0.2, y: 0.3 },
    layer: "student",
    at: Date.now(),
    color: "#c0201a",
    width: 0.004,
    points: [
      { x: 0, y: 0 },
      { x: 0.25, y: 0.06 },
      { x: 0.45, y: -0.04 },
    ],
  });
  md.useAnnot.getState().apply((doc) => md.addMark(md.addMark(doc, ink(1, "probe-a")), ink(4, "probe-b")));
  return md.useAnnot.getState().history.present.marks.length;
});
assert(seeded === 2, `seeded ${seeded} marks on pages 2 and 5`);
await page.waitForTimeout(600);

// --- helpers ------------------------------------------------------------------------------

// The reader's chrome auto-hides after 3s (opacity 0, pointer-events none), so wake it with a
// tap on the sheet before reaching for the ⚙ — and confirm the button is really the thing at
// its own centre, rather than trusting a timer. Opening the menu pins the chrome up.
const chromeUp = () =>
  page.evaluate(() => {
    const b = document.querySelector('[aria-label="Reader settings"]');
    if (!b) return false;
    const r = b.getBoundingClientRect();
    const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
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

const tileSel = (n) => `[role="button"][aria-label="Page ${n}"]`;
const tiles = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="button"][aria-label^="Page "]')].map((b) => ({
      label: b.getAttribute("aria-label"),
      pressed: b.getAttribute("aria-pressed"),
      thumb: !!b.querySelector("img"),
      cropped: !!b.querySelector('[aria-label="cropped"]'),
    })),
  );
const allTilesIn = (n) =>
  page.waitForFunction(
    (want) => document.querySelectorAll('[role="button"][aria-label^="Page "] img').length >= want,
    n,
    { timeout: 60_000 },
  );
const tileSrc = (n) => page.evaluate((s) => document.querySelector(`${s} img`)?.getAttribute("src") ?? null, tileSel(n));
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
const headerHint = () => page.evaluate(() => document.querySelector('[aria-label="Select pages"]')?.previousElementSibling?.textContent ?? null);

/** Count reddish pixels in a JPEG/data URL, decoded by the page's own canvas. The seeded ink
 *  is #c0201a on a grey-only scan, so "reddish" is an exact test for it. */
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
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 120 && d[i] - d[i + 1] > 50 && d[i] - d[i + 2] > 50) red++;
    }
    const out = { red, w: c.width, h: c.height };
    c.width = 0;
    c.height = 0;
    return out;
  }, src);

/** Every page image's JPEG bytes, in file order, sliced straight out of the PDF. */
const jpegStreams = (buf) => {
  const t = buf.toString("latin1"); // 1 char == 1 byte, so a text index IS a byte offset
  const out = [];
  const re = /\/Subtype \/Image [^>]*\/Length (\d+) >>\nstream\n/g;
  for (let m; (m = re.exec(t)); ) {
    const start = m.index + m[0].length;
    out.push(buf.subarray(start, start + Number(m[1])));
  }
  return out;
};
const pagesInFile = async (buf) => {
  const out = [];
  for (const j of jpegStreams(buf)) out.push(await redPixels(`data:image/jpeg;base64,${j.toString("base64")}`));
  return out;
};
const pageCountInFile = (buf) => Number(/\/Type \/Pages \/Count (\d+)/.exec(buf.toString("latin1"))?.[1]);

/** Confirm the export sheet's button and catch the file that comes out. */
const exportFile = async () => {
  const dl = page.waitForEvent("download", { timeout: 120_000 });
  await clickButton(/^Export \d+ pages?$/);
  const file = await dl;
  const path = `${OUT}/${file.suggestedFilename()}`;
  await file.saveAs(path);
  return { name: file.suggestedFilename(), bytes: readFileSync(path) };
};

// --- 1. the ⚙ row opens the organizer; its tiles carry the marks ---------------------------

await openMenu();
assert((await buttonText(/^Crop page/)) === null, "no separate 'Crop page' row in the ⚙ menu");
await page.screenshot({ path: `${OUT}/1-menu.png` });
await page.click("text=Organize pages…");
await page.waitForSelector(tileSel(1), { timeout: 20_000 });
await allTilesIn(PAGES);
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/2-organizer.png` });

{
  const t = await tiles();
  assert(t.length === PAGES && t.every((x) => x.thumb), `organizer shows ${t.length} tiles with thumbnails`);
  assert(t.every((x) => x.pressed === null), "tiles are not selectable while browsing (no aria-pressed)");
  const r1 = await redPixels(await tileSrc(1));
  const r2 = await redPixels(await tileSrc(2));
  const r5 = await redPixels(await tileSrc(5));
  assert(r2.red > 0 && r5.red > 0, `tiles carry the marks: page 2 ${r2.red} red px, page 5 ${r5.red}`);
  assert(r1.red === 0, `an unmarked page's tile has no ink (page 1: ${r1.red})`);
  assert((await buttonText(/Export all|Export selected/)) === null, "no 'Export all' / 'Export selected' buttons");
  assert(
    (await buttonText(/^Export PDF…$/)) !== null &&
      (await buttonText(/^Save a copy$/)) !== null &&
      (await buttonText(/^Save to this sheet$/)) !== null,
    "bottom bar: Export PDF… + Save a copy + Save to this sheet",
  );
  assert((await buttonText(/^Duplicate|^Delete|^Crop/)) === null, "no page actions before Select");
}

// --- 2. Select is a mode: tap to choose, then Delete / Duplicate ----------------------------

await page.click('[aria-label="Select pages"]');
await page.waitForTimeout(150);
{
  const t = await tiles();
  assert(t.every((x) => x.pressed === "false"), "Select mode: every tile is now a selectable, unticked control");
  assert((await buttonText(/^Duplicate$/)) !== null && (await buttonText(/^Delete$/)) !== null && (await buttonText(/^Crop$/)) !== null, "Select mode shows Duplicate / Delete / Crop (disabled until something is chosen)");
  await page.click(tileSel(1));
  await page.waitForTimeout(100);
  assert((await tiles())[0].pressed === "true", "tapping a tile ticks it");
  await page.screenshot({ path: `${OUT}/3-selected.png` });
  await clickButton(/^Delete \(1\)$/);
  await page.waitForTimeout(200);
  const after = await tiles();
  assert(after.length === PAGES - 1, `Delete (1) removes the page: ${after.length} tiles`);
  assert((await page.locator('[aria-label="Select pages"]').count()) === 1, "the action ends Select mode");
  assert((await headerHint()) === `${PAGES - 1} pages`, `header counts ${PAGES - 1} pages`);
}

// Duplicate what is now page 1 (source page 2, the marked one).
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(1));
await clickButton(/^Duplicate \(1\)$/);
// A marked page is duplicated two different ways, so the organizer asks which.
await page.waitForSelector('[role="dialog"][aria-label="Duplicate pages"]', { timeout: 10_000 });
await page.screenshot({ path: `${OUT}/4a-duplicate-choice.png` });
assert(true, "duplicating a marked page asks with or without annotations");
await clickButton(/^With annotations$/);
await page.waitForTimeout(200);
await allTilesIn(PAGES);
{
  const t = await tiles();
  assert(t.length === PAGES, `"With annotations" adds a page: ${t.length} tiles`);
  const a = await redPixels(await tileSrc(1));
  const b = await redPixels(await tileSrc(2));
  assert(a.red > 0 && a.red === b.red, `both copies carry the ink (${a.red} red px twice)`);
  assert((await buttonText(/^Reset$/)) !== null, "Reset appears once the arrangement changed");
}

// …and the other answer: a clean copy of the same music, beside the marked original.
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(2));
await clickButton(/^Duplicate \(1\)$/);
await page.waitForSelector('[role="dialog"][aria-label="Duplicate pages"]', { timeout: 10_000 });
await clickButton(/^Without annotations$/);
await page.waitForTimeout(200);
await allTilesIn(PAGES + 1);
{
  const t = await tiles();
  assert(t.length === PAGES + 1, `"Without annotations" adds a page: ${t.length} tiles`);
  const orig = await redPixels(await tileSrc(2));
  const clean = await redPixels(await tileSrc(3));
  assert(orig.red > 0 && clean.red === 0, `the clean copy's tile has no ink (${orig.red} → ${clean.red} red px)`);
}
await page.screenshot({ path: `${OUT}/4-arranged.png` });

// An unmarked page has nothing to choose, so it is duplicated without being asked — then
// undone, so the arrangement the rest of the run asserts on stays as it was.
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(5));
await clickButton(/^Duplicate \(1\)$/);
await page.waitForTimeout(300);
assert(
  (await page.locator('[role="dialog"][aria-label="Duplicate pages"]').count()) === 0 &&
    (await tiles()).length === PAGES + 2,
  "an unmarked page duplicates straight away, with no question",
);
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(6));
await clickButton(/^Delete \(1\)$/);
await page.waitForTimeout(200);

// --- 3. Export PDF: the arrangement, marks burned in ----------------------------------------

await clickButton(/^Export PDF…$/);
await page.waitForSelector('[role="dialog"][aria-label="Export PDF"]');
const sw = page.locator('[role="switch"][aria-label="Include annotations"]');
assert((await sw.count()) === 1 && (await sw.getAttribute("aria-checked")) === "true", "export sheet offers 'Include annotations', ON");
await page.screenshot({ path: `${OUT}/5-export-sheet.png` });
{
  const { name, bytes } = await exportFile();
  const pages = await pagesInFile(bytes);
  assert(name.endsWith("-marked.pdf"), `marked export is named for it: ${name}`);
  assert(pageCountInFile(bytes) === ARRANGED, `file has ${pageCountInFile(bytes)} pages (arranged: 2, 2, 2-clean, 3, 4, 5, 6)`);
  assert(INKED.every((i) => pages[i].red > 0), `ink on pages ${INKED.map((i) => i + 1).join(", ")}: ${pages.map((p) => p.red).join(",")}`);
  assert(pages.every((p, i) => INKED.includes(i) || p.red === 0), "…and none on the others — including the clean duplicate");
  assert(pages[1].red > 0 && pages[2].red === 0, "the two duplicates of page 2 differ exactly as asked: one inked, one clean");
  await page.waitForTimeout(500);
  assert((await page.locator('[role="dialog"][aria-label="Export PDF"]').count()) === 0, "the sheet closes after a successful export");
  assert((await page.locator("text=marked PDF").count()) > 0, "status line reports the marked PDF");
}

// --- 4. Export again, CLEAN: the switch strips the tiles and the file --------------------------

await clickButton(/^Export PDF…$/);
await page.waitForSelector('[role="dialog"][aria-label="Export PDF"]');
const markedSrc = await tileSrc(1);
await sw.click();
assert((await sw.getAttribute("aria-checked")) === "false", "switch flips OFF");
await page.waitForFunction(
  (prev) => {
    const p1 = document.querySelector('[role="button"][aria-label="Page 1"] img')?.getAttribute("src");
    return !!p1 && p1 !== prev;
  },
  markedSrc,
  { timeout: 60_000 },
);
await allTilesIn(ARRANGED);
{
  const r = await redPixels(await tileSrc(1));
  assert(r.red === 0, `tiles go clean with the switch off (page 1: ${r.red} red px)`);
  await page.screenshot({ path: `${OUT}/6-export-clean.png` });
  const { name, bytes } = await exportFile();
  const pages = await pagesInFile(bytes);
  assert(name.endsWith("-pages.pdf"), `clean export is named for it: ${name}`);
  assert(pages.length === ARRANGED && pages.every((p) => p.red === 0), `not one red pixel in the clean file: ${pages.map((p) => p.red).join(",")}`);
  await page.waitForTimeout(500);
  await allTilesIn(ARRANGED);
  const back = await redPixels(await tileSrc(1));
  assert(back.red > 0, "tiles show the marks again once the sheet is gone");
}

// --- 5. Crop, on a selection, from inside the organizer ------------------------------------

await page.click('[aria-label="Select pages"]');
await page.click(tileSel(4)); // source page 3, unmarked
await clickButton(/^Crop \(1\)$/);
await page.waitForSelector("[data-crop-box]", { timeout: 20_000 });
await page.waitForTimeout(600); // the preview lands and sets the frame's aspect
{
  const h = await page.evaluate(() => {
    const r = document.querySelector('[data-crop-handle="se"]').getBoundingClientRect();
    const box = document.querySelector("[data-crop-box]").getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, box };
  });
  // Drag the south-east handle halfway in on both axes.
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x - h.box.width * 0.25, h.y - h.box.height * 0.25, { steps: 6 });
  await page.mouse.move(h.x - h.box.width * 0.5, h.y - h.box.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const box = await page.evaluate(() => {
    const b = document.querySelector("[data-crop-box]");
    return { w: parseFloat(b.style.width), h: parseFloat(b.style.height) };
  });
  assert(box.w < 60 && box.h < 60, `crop box now keeps ${box.w.toFixed(0)}% × ${box.h.toFixed(0)}% of the page`);
  await page.screenshot({ path: `${OUT}/7-crop.png` });
  await clickButton(/^Apply$/);
  await page.waitForTimeout(200);
  await allTilesIn(ARRANGED);
  const t = await tiles();
  assert(t[3].cropped && !t[2].cropped && !t[4].cropped, "the cropped tile is badged ✂; its neighbours are not");
  assert((await page.locator('[aria-label="Select pages"]').count()) === 1, "Apply ends Select mode");
}
await page.screenshot({ path: `${OUT}/8-cropped-tile.png` });

await clickButton(/^Export PDF…$/);
await page.waitForSelector('[role="dialog"][aria-label="Export PDF"]');
{
  // The sheet remembers the last choice while the organizer is open — it is still OFF from the
  // clean export above, which is exactly what the tiles are showing. Flip it back ON, so this
  // file proves the switch works in both directions AND that a crop cuts one page only.
  assert((await sw.getAttribute("aria-checked")) === "false", "the sheet remembers the last marks choice");
  await sw.click();
  assert((await sw.getAttribute("aria-checked")) === "true", "switch flips back ON");
  const { bytes } = await exportFile();
  const pages = await pagesInFile(bytes);
  assert(pages[3].w < pages[1].w * 0.6 && pages[3].h < pages[1].h * 0.6, `the cropped page is cut in the file: ${pages[3].w}×${pages[3].h} vs ${pages[1].w}×${pages[1].h}`);
  assert(INKED.every((i) => pages[i].red > 0), `marks are back on the marked pages: ${pages.map((p) => p.red).join(",")}`);
  assert(pages[2].red === 0, "…and the clean duplicate is still clean, switch or no switch");
  assert(pages[4].w === pages[1].w && pages[6].w === pages[1].w, "the crop touched only the page it was applied to");
  await page.waitForTimeout(400);
}

// --- 6. Save copy: a new Library document, marks carried as MARKS ----------------------------

await clickButton(/^Save a copy$/);
await page.waitForFunction(() => (document.body.textContent ?? "").includes("Saved a copy"), null, { timeout: 120_000 });
{
  const copy = await page.evaluate(async () => {
    const { useImports } = await import("/src/state/useImports.ts");
    const md = await import("/src/library/annot/markDoc.ts");
    const list = useImports.getState().list;
    const row = list.find((d) => d.id !== "harness-scan");
    if (!row) return { list: list.length };
    const doc = await md.loadDoc(row.id);
    return {
      list: list.length,
      title: row.title,
      pageCount: row.pageCount,
      source: row.source,
      intrinsic: [Math.round(row.intrinsicW), Math.round(row.intrinsicH)],
      marks: doc.marks.map((m) => [m.id, m.anchor.page]),
    };
  });
  assert(copy.list === 2, `the Library now holds ${copy.list} documents`);
  assert(copy.title === "Probe copy" && copy.source === "edit", `the copy took the typed name: "${copy.title}" (${copy.source})`);
  assert(copy.pageCount === ARRANGED, `the copy has ${copy.pageCount} pages`);
  // Output pages 1 and 2 inherit source page 2's ink; page 3 is the duplicate made WITHOUT it
  // and must come through blank; page 6 is source page 5. Everything else had nothing on it.
  const want = [
    ["probe-a@0", 0],
    ["probe-a@1", 1],
    ["probe-b@5", 5],
  ];
  assert(JSON.stringify(copy.marks) === JSON.stringify(want), `the copy's marks are re-anchored to its pages, and the clean duplicate stayed clean: ${JSON.stringify(copy.marks)}`);
}
await page.screenshot({ path: `${OUT}/9-saved.png` });

// --- 7. Reset, and Done ---------------------------------------------------------------------
await clickButton(/^Reset$/);
await page.waitForTimeout(150);
assert((await tiles()).length === PAGES && !(await tiles()).some((t) => t.cropped), "Reset restores the original pages");
assert((await buttonText(/^Reset$/)) === null, "…and Reset disappears");
// The organizer's own Done — `[aria-label="Close"]` alone also matches the reader's ✕ beneath.
await page.click('button:has-text("Done")');
await page.waitForTimeout(300);
assert((await page.locator(tileSel(1)).count()) === 0, "Done closes the organizer");

// --- 8. ⚙ "Export PDF…" opens the organizer with the sheet up ------------------------------
await openMenu();
await page.click("text=Export PDF…");
await page.waitForSelector('[role="dialog"][aria-label="Export PDF"]', { timeout: 20_000 });
assert((await page.locator(tileSel(1)).count()) === 1, "⚙ Export PDF… lands in the organizer with the export sheet raised");
await page.screenshot({ path: `${OUT}/10-export-entry.png` });

await browser.close();
console.log(process.exitCode ? "PROBE FAILED" : "PROBE PASSED");
