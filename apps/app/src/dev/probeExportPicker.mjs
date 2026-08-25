/**
 * DEV PROBE — drive "Export PDF" → the page picker → a real exported file.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeExportPicker.mjs [webkit|chromium]
 *
 * WHY IT EXISTS: there is no jsdom here, so the picker's behaviour cannot be asserted in
 * vitest — only `resolveExportPages`' arithmetic can. What this proves that a unit test
 * cannot: the picker opens over the reader, the tiles carry the MARKS (so a tile is a
 * picture of the exported page, not of the bare scan), deselecting really narrows the file,
 * and the bytes that come out have exactly the chosen pages in them.
 *
 * `navigator.share` is removed before the app loads so `shareOrSaveFile` takes its download
 * branch and playwright can catch the file. On the phone that same call raises the OS share
 * sheet; the bytes are identical either way.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const OUT = process.argv[3] ?? "/tmp/export-picker";
const PAGES = 6;

mkdirSync(OUT, { recursive: true });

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

const log = (...a) => console.log(...a);

await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}&px=900`);
await page.waitForFunction(() => window.__harness?.ready === true, null, { timeout: 60_000 });
await page.waitForSelector("[data-page]", { timeout: 60_000 });
await page.waitForTimeout(2500);

// Put real ink on pages 2 and 5 (0-based anchors 1 and 4), through the same store the pen
// writes to — so `markedPages`, the ✎ badge and the burned-in thumbnails all see it.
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
  md.useAnnot
    .getState()
    .apply((doc) => md.addMark(md.addMark(doc, ink(1, "probe-a")), ink(4, "probe-b")));
  return md.useAnnot.getState().history.present.marks.length;
});
log(`seeded marks: ${seeded}`);

await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/1-reader.png` });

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
for (let i = 0; i < 8 && !(await chromeUp()); i++) {
  await page.mouse.click(215, 430);
  await page.waitForTimeout(350);
}
if (!(await chromeUp())) throw new Error("could not bring the reader chrome back up");

await page.click('[aria-label="Reader settings"]');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/2-menu.png` });
await page.click("text=Export PDF…");

await page.waitForSelector('button[aria-label^="Page 1,"]', { timeout: 20_000 });
// Give the thumbnails (one page at a time, through the reader's queue) time to land.
await page.waitForFunction(
  (n) => document.querySelectorAll('button[aria-label*=", included"] img, button[aria-label*=", left out"] img').length >= n,
  PAGES,
  { timeout: 60_000 },
);
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/3-picker-all.png` });

const readState = () =>
  page.evaluate(() => {
    const tiles = [...document.querySelectorAll("button[aria-label^='Page ']")]
      .filter((b) => b.getAttribute("aria-label").includes(","))
      .map((b) => ({
        label: b.getAttribute("aria-label"),
        on: b.getAttribute("aria-pressed") === "true",
        thumb: !!b.querySelector("img"),
        marked: b.textContent.includes("✎"),
      }));
    const btn = [...document.querySelectorAll("button")].find((b) =>
      /^Export |^Pick at least/.test(b.textContent ?? ""),
    );
    const header = document.querySelector("span + span")?.textContent ?? "";
    return { tiles, action: btn?.textContent ?? null, header };
  });

log("all selected:", JSON.stringify(await readState(), null, 1));

// Deselect everything, then pick only the two marked pages.
await page.click("text=None");
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/4-picker-none.png` });
log("none selected:", (await readState()).action);

await page.click("text=Marked (2)");
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/5-picker-marked.png` });
const chosen = await readState();
log("marked only:", JSON.stringify(chosen.tiles.map((t) => `${t.label}|thumb=${t.thumb}|✎=${t.marked}`), null, 1));
log("action:", chosen.action);

// Confirm, and catch the file that comes out.
const dl = page.waitForEvent("download", { timeout: 120_000 });
await page.click(`text=${chosen.action}`);
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/6-exporting.png` });
const file = await dl;
const path = `${OUT}/${file.suggestedFilename()}`;
await file.saveAs(path);

const bytes = readFileSync(path);
const text = bytes.toString("latin1");
const count = /\/Type \/Pages \/Count (\d+)/.exec(text)?.[1];
log(`downloaded ${file.suggestedFilename()} — ${bytes.length} bytes, /Count ${count}`);
log(`images: ${(text.match(/\/Subtype \/Image/g) ?? []).length}`);

await page.waitForTimeout(1200);
const closed = await page.evaluate(
  () => document.querySelectorAll("button[aria-label$=' included']").length === 0,
);
log(`picker closed after export: ${closed}`);
await page.screenshot({ path: `${OUT}/7-after.png` });

// --- Round two: the same two pages, CLEAN -------------------------------------------
// "Include annotations" is the picker's one output choice. What this round proves: the
// switch is there (there IS ink to leave out), flipping it strips the red from the tiles —
// so the gallery is still a picture of the file — and the file that comes out has the same
// pages with not one red pixel in them, under a different name. The seeded ink is
// #c0201a on a grey-only scan, so "reddish" pixels are an exact test for it.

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

/** Count reddish pixels in a JPEG/data URL, decoded by the page's own canvas. */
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
    c.width = 0;
    c.height = 0;
    return red;
  }, src);

const redInFile = async (buf) => {
  const reds = [];
  for (const j of jpegStreams(buf)) reds.push(await redPixels(`data:image/jpeg;base64,${j.toString("base64")}`));
  return reds;
};

const tileSrcs = (ns) =>
  page.evaluate(
    (list) =>
      list.map((n) => document.querySelector(`button[aria-label^="Page ${n},"] img`)?.getAttribute("src") ?? null),
    ns,
  );

const redInTiles = async (ns) => {
  const out = [];
  for (const s of await tileSrcs(ns)) out.push(s ? await redPixels(s) : null);
  return out;
};

log(`red pixels per page in ${file.suggestedFilename()}: ${JSON.stringify(await redInFile(bytes))}`);

for (let i = 0; i < 8 && !(await chromeUp()); i++) {
  await page.mouse.click(215, 430);
  await page.waitForTimeout(350);
}
if (!(await chromeUp())) throw new Error("could not bring the reader chrome back up (round 2)");
await page.click('[aria-label="Reader settings"]');
await page.waitForTimeout(400);
await page.click("text=Export PDF…");
await page.waitForSelector('button[aria-label^="Page 1,"]', { timeout: 20_000 });
const allTilesIn = () =>
  page.waitForFunction(
    (n) => document.querySelectorAll('button[aria-label*=", included"] img, button[aria-label*=", left out"] img').length >= n,
    PAGES,
    { timeout: 60_000 },
  );
await allTilesIn();
await page.click("text=None");
await page.click("text=Marked (2)");
await page.waitForTimeout(300);

const sw = page.locator('[role="switch"][aria-label="Include annotations"]');
log(`switch present: ${await sw.count()}, checked: ${await sw.getAttribute("aria-checked")}`);
const markedSrcs = await tileSrcs([2, 5]);
const redMarkedTiles = await redInTiles([2, 5]);
await page.screenshot({ path: `${OUT}/8-picker-marked-on.png` });

await sw.click();
await page.waitForTimeout(150);
log(`switch checked after flip: ${await sw.getAttribute("aria-checked")}`);
log(`hint says clean: ${(await page.locator("text=Pages only").count()) > 0}`);
// The tiles drop to their placeholders and come back clean — wait for page 2's picture to be a
// DIFFERENT one, not merely for a picture to be there.
await page.waitForFunction(
  (prev) => {
    const tiles = document.querySelectorAll('button[aria-label*=", included"] img, button[aria-label*=", left out"] img');
    const p2 = document.querySelector('button[aria-label^="Page 2,"] img')?.getAttribute("src");
    return tiles.length >= 6 && !!p2 && p2 !== prev;
  },
  markedSrcs[0],
  { timeout: 60_000 },
);
await page.waitForTimeout(300);
const redCleanTiles = await redInTiles([2, 5]);
log(`red pixels in tiles 2,5 — marked: ${JSON.stringify(redMarkedTiles)}, clean: ${JSON.stringify(redCleanTiles)}`);
log(`✎ badges still shown on clean tiles: ${(await readState()).tiles.filter((t) => t.marked).length}`);
await page.screenshot({ path: `${OUT}/9-picker-clean.png` });

const clean = await readState();
log("clean action:", clean.action);
const dl2 = page.waitForEvent("download", { timeout: 120_000 });
await page.click(`text=${clean.action}`);
const file2 = await dl2;
const path2 = `${OUT}/${file2.suggestedFilename()}`;
await file2.saveAs(path2);
const bytes2 = readFileSync(path2);
const text2 = bytes2.toString("latin1");
log(
  `downloaded ${file2.suggestedFilename()} — ${bytes2.length} bytes, /Count ${/\/Type \/Pages \/Count (\d+)/.exec(text2)?.[1]}, images ${(text2.match(/\/Subtype \/Image/g) ?? []).length}`,
);
log(`red pixels per page in ${file2.suggestedFilename()}: ${JSON.stringify(await redInFile(bytes2))}`);
log(`clean file differs from marked file: ${!bytes.equals(bytes2)}`);
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/10-after-clean.png` });

await browser.close();
