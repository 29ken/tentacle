/**
 * DEV PROBE — does a library board tile actually wear its piece's FIRST PAGE?
 *
 *   npx vite --port 5247 --strictPort         # from apps/app
 *   node src/dev/probeBoardCovers.mjs [chromium|webkit]
 *
 * WHY IT EXISTS: `covers.ts` unit-tests only its arithmetic — which document has a cover and
 * how big it is drawn. Everything that can actually FAIL is unreachable from a unit test in a
 * project with no jsdom: whether the page renders at all, whether the JPEG comes out WHITE (the
 * failure this codebase has hit repeatedly — see `pdf-blank-cache-poison`), whether a stored
 * cover reads back with a MIME type an `<img>` will decode, and whether any of it reaches the
 * tile. So this drives the real app in a real engine and then looks at the pixels.
 *
 * A MusicXML score has no pixels anywhere until OSMD draws them, so it gets its own leg: the
 * seeded Fundamentals sheet, engraved onto a frozen A4 page and checked for actual ink.
 *
 * A scan's cover has three routes and each one gets a leg that can ONLY be satisfied by that
 * route, by taking the other two away first:
 *   - RENDERED from the PDF, with the cover store and the page cache wiped.
 *   - From the COVER STORE, with the page cache wiped.
 *   - From the READER'S PAGE CACHE, with the cover store wiped and the PDF itself deleted.
 * Every leg also samples the picture for dark AND light pixels, because "a white rectangle
 * faded in over the tile" passes every structural check there is and is the bug to catch.
 *
 * ENGINE. Default chromium, because legs 2 and 3 need storage to survive a reload and WebKit
 * under Playwright serves an EPHEMERAL Cache Storage — every bucket comes back empty after a
 * reload, imports included, so a document there has no bytes to render from and the legs would
 * fail for a reason that has nothing to do with covers. Run `webkit` too when touching the
 * decode path: it is the engine inside the phone's WKWebView and the one that may decline
 * `createImageBitmap`'s resize options. It runs the two legs that need no reload.
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const reloadSurvives = process.argv[2] !== "webkit";
const BASE = "http://localhost:5247";

/**
 * A one-page PDF with real ink on it: a black title bar and ten five-line staves, drawn as
 * vector ops so no font resource is needed. Deliberately NOT blank — a blank page cannot tell
 * "the cover rendered" from "the cover is white", which is the whole point of the pixel checks.
 */
function inkedPdf() {
  let ops = "0 0 0 rg\n";
  ops += "72 700 468 28 re f\n"; // a title bar across the top of the page
  ops += "0.6 w\n";
  for (let s = 0; s < 10; s++) {
    const top = 640 - s * 62;
    for (let line = 0; line < 5; line++) {
      const y = top - line * 7;
      ops += `72 ${y} m 540 ${y} l S\n`;
    }
  }
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const seed = () => {
  const set = (k, v) => localStorage.setItem(k, v);
  set("tentacle.token", "probe-token");
  set("tentacle.community.v1", JSON.stringify({ user: { id: 1, username: "probe", email: "p@x.com" } }));
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", "light");
  set("tentacle.skin", "classic");
  set("tentacle.library.view", "board");
};

/** Drop the named caches (and the reader's page index with them), so the next cover has to
 *  come from somewhere further down the chain. */
const wipe = (page, ...needles) =>
  page.evaluate(async (ns) => {
    if (ns.includes("pages")) localStorage.removeItem("tentacle.pagecache.index");
    for (const name of await caches.keys()) {
      if (ns.some((n) => name.includes(n))) await caches.delete(name);
    }
  }, needles);

/** Is there a cover on the document tile, and does it have ink on it? */
const inspectCover = (page, sel = ".lib-tile .lib-doc-page") =>
  page.evaluate(async (q) => {
    const span = document.querySelector(q);
    const img = span?.querySelector("img");
    if (!img) return { span: !!span, present: false };
    if (!img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    // Sample the whole cover: a rendered page of staves has plenty of dark pixels AND plenty
    // of paper. All-light is a blank cover; all-dark is a black box.
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let dark = 0;
    let light = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (luma < 100) dark += 1;
      else if (luma > 200) light += 1;
    }
    const px = data.length / 4;
    return {
      span: true,
      present: true,
      w: img.naturalWidth,
      h: img.naturalHeight,
      faded: span.classList.contains("is-on"),
      darkPct: Number(((100 * dark) / px).toFixed(2)),
      lightPct: Number(((100 * light) / px).toFixed(2)),
      aspect: Number((img.naturalHeight / img.naturalWidth).toFixed(3)),
    };
  }, sel);

const storedCovers = (page) =>
  page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (!name.includes("covers")) continue;
      return (await (await caches.open(name)).keys()).length;
    }
    return 0;
  });

const openLibrary = async (page, settle = 2500) => {
  await page.waitForTimeout(6500); // the intro veil — never blind-click it away
  await page.locator('[aria-label="Library"]').click();
  await page.waitForTimeout(settle);
};

/** A cover is a page of music: mostly paper, with real ink on it. */
const isAPage = (c) => c.present && c.w > 0 && c.h > 0 && c.darkPct > 0.5 && c.lightPct > 40;

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  await page.addInitScript(seed);
  await page.route("**/api.jointentacle.com/**", (r) => r.abort());
  page.on("dialog", (d) => d.accept("Probe Cover Piece"));

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await openLibrary(page, 1500);

  // --- import one scan through the real file input --------------------------------------
  await page.locator('[aria-label*="Add"], [aria-label*="add"], .library-fab').first().click();
  await page.waitForTimeout(500);
  await page.locator(".library-fab-item", { hasText: /new music/i }).first().click();
  await page.waitForTimeout(800);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: "IMSLP999-PMLP1-Probe_Cover.pdf",
    mimeType: "application/pdf",
    buffer: inkedPdf(),
  });
  await page.waitForTimeout(6000);

  // --- leg 1: a cover appears at all --------------------------------------------------------
  // Straight after an import, by whichever route is cheapest — the legs below are the ones
  // that pin down WHICH route.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(2500);
  const first = await inspectCover(page);
  const wroteCover = await storedCovers(page);
  await page.screenshot({ path: "/tmp/board-covers-first.png" });
  console.log("leg 1 (a cover at all):", JSON.stringify(first), "covers stored:", wroteCover);

  const checks = {
    "a cover appears on the board": first.present === true,
    "it is a page of music, not a blank or a black box": isAPage(first),
    "it faded in": first.faded === true,
    "it was written to the cover store": wroteCover >= 1,
  };

  let rendered = null;
  let stored = null;
  let cheap = null;
  if (reloadSurvives) {
    // --- leg 2: rendered from the PDF -----------------------------------------------------
    // Cover store and page cache both gone, so the only place a cover can come from is pdf.js
    // and the pinned file. This is what a document nobody has ever opened does.
    await wipe(page, "pages", "covers");
    await page.reload({ waitUntil: "domcontentloaded" });
    await openLibrary(page, 5000);
    rendered = await inspectCover(page);
    await page.screenshot({ path: "/tmp/board-covers-rendered.png" });
    console.log("leg 2 (rendered from the PDF):", JSON.stringify(rendered));

    // --- leg 3: read back out of the cover store ------------------------------------------
    // Page cache still gone, cover store now warm: whatever appears came off disk.
    await wipe(page, "pages");
    await page.reload({ waitUntil: "domcontentloaded" });
    await openLibrary(page, 2500);
    stored = await inspectCover(page);
    await page.screenshot({ path: "/tmp/board-covers-stored.png" });
    console.log("leg 3 (from the cover store):", JSON.stringify(stored));

    // --- leg 4: from the reader's page cache ----------------------------------------------
    // Open the document so the reader caches page 1 again, then take the PDF ITSELF away
    // along with the cover store. Nothing is left to render from, so a cover that still
    // appears can only have been decoded down from the reader's cached page — which is the
    // path every document the player actually uses takes, and the one worth proving rather
    // than assuming. Deliberately last: it destroys the pinned file.
    await page.locator(".lib-tile .lib-doc").first().click();
    await page.waitForTimeout(5000);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1500);
    await wipe(page, "covers", "imports");
    await page.reload({ waitUntil: "domcontentloaded" });
    await openLibrary(page, 5000);
    cheap = await inspectCover(page);
    await page.screenshot({ path: "/tmp/board-covers-cheap-only.png" });
    console.log("leg 4 (page cache, PDF removed):", JSON.stringify(cheap));

    Object.assign(checks, {
      "a never-opened document is rendered from its PDF": rendered.present === true,
      "the rendered cover is a page too": isAPage(rendered),
      "it comes back off disk on the next visit": stored.present === true,
      "the stored cover is the same picture": Math.abs(stored.darkPct - rendered.darkPct) < 1,
      "a cover is made from the reader's cached page alone": cheap.present === true,
      "that one is a page too": isAPage(cheap),
    });
  } else {
    console.log("legs 2-4 skipped: this engine's Cache Storage does not survive a reload");
  }

  // --- leg 5: a MusicXML score is ENGRAVED ------------------------------------------------
  // The seeded Fundamentals folder holds a generated sheet — a score doc, whose cover cannot be
  // decoded from anything and has to be drawn by OSMD onto a frozen A4 page (`scoreCover.ts`).
  const before = await storedCovers(page);
  await page.locator(".lib-tile", { hasText: /fundamentals/i }).first().click();
  await page.waitForTimeout(9000);
  const engraved = await inspectCover(page);
  const afterScore = await storedCovers(page);
  await page.screenshot({ path: "/tmp/board-covers-score.png" });
  console.log("leg 5 (engraved score):", JSON.stringify(engraved), "covers stored:", `${before}→${afterScore}`);

  // ...and it too comes back off disk rather than being engraved again.
  let engravedAgain = engraved;
  if (reloadSurvives) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await openLibrary(page, 2000);
    await page.locator(".lib-tile", { hasText: /fundamentals/i }).first().click();
    await page.waitForTimeout(3000);
    engravedAgain = await inspectCover(page);
    console.log("leg 5b (score, off disk):", JSON.stringify(engravedAgain));
  }
  // Back out to the root board. A reload rather than the folder's own back arrow: the tab is a
  // single-page view with no browser history entry of its own, so `goBack` leaves the app, and
  // the next leg needs the root board with its view toggle.
  await page.reload({ waitUntil: "domcontentloaded" });
  await openLibrary(page, 2000);

  Object.assign(checks, {
    "a score gets an engraved cover": engraved.present === true,
    // A scale sheet is one system on a full page, so it is legitimately mostly paper — but ink
    // there must be, or OSMD drew nothing and the JPEG is a white rectangle.
    "the engraving actually drew notes": engraved.darkPct > 0.1 && engraved.lightPct > 80,
    "it is a whole A4 page, not a crop": Math.abs(engraved.aspect - Math.SQRT2) < 0.05,
    "engraving it stored a second cover": afterScore > before,
    "a score's cover also comes back off disk": engravedAgain.present === true,
  });

  // --- leg 6: the list view is untouched ---------------------------------------------------
  await page.locator('[aria-label="List view"]').click();
  await page.waitForTimeout(1200);
  const rows = await page.evaluate(() => ({
    rows: document.querySelectorAll(".lib-tile.is-row").length,
    covers: document.querySelectorAll(".lib-tile.is-row .lib-doc-page").length,
  }));
  await page.screenshot({ path: "/tmp/board-covers-list.png" });
  console.log("leg 6 (list view):", JSON.stringify(rows));
  Object.assign(checks, {
    "the list view still shows its rows": rows.rows >= 1,
    "a row wears no cover — at 46px it would be a smudge": rows.covers === 0,
  });

  for (const [what, pass] of Object.entries(checks)) console.log(pass ? `  ok  ${what}` : `  FAIL ${what}`);
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? "PASS" : "FAIL");
  await browser.close();
  process.exit(ok ? 0 : 1);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
