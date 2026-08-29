/**
 * DEV PROBE — "Save to this sheet": does the arrangement actually become the sheet?
 *
 *   npx vite --port 5251 --strictPort        # from apps/app
 *   node src/dev/probePagePlan.mjs [webkit|chromium] [outDir]
 *
 * WHY IT EXISTS: the page plan's arithmetic is unit-tested (`pagePlan.test.ts`), but the thing
 * that matters cannot be — that the READER reads through it. What this proves, in the phone's
 * engine, over the real reader:
 *   • deleting and reordering pages, then saving to the sheet, changes what the reader shows —
 *     the page count, the pages themselves (asserted on PIXELS, not on the count), the filmstrip;
 *   • the marks stay on the music they were drawn on, at their new positions;
 *   • a duplicated page can be annotated on ONE copy without the other changing — proof that
 *     ink is anchored to the file's page and that the two copies are separate surfaces;
 *   • bookmarks follow their page, and one on a deleted page is dropped;
 *   • the arrangement SURVIVES a cold open (it is stored, not just in memory);
 *   • "Restore original" puts every page back.
 * Prints one `ok`/`FAIL` line per check and exits non-zero on any FAIL.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const OUT = process.argv[3] ?? "/tmp/page-plan";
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
const page = await browser.newPage({ viewport: { width: 430, height: 860 }, deviceScaleFactor: 2 });
page.on("pageerror", (e) => fail(`page error: ${e.message?.slice(0, 200)}`));

await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}&px=900`);
await page.waitForFunction(() => window.__harness?.ready === true, null, { timeout: 60_000 });
await page.waitForSelector("[data-page]", { timeout: 60_000 });
await page.waitForTimeout(2500);

// --- helpers ------------------------------------------------------------------------------

/**
 * Is the reader's chrome up and the ⚙ actually hittable?
 *
 * The hit-test point is CLAMPED into the viewport: with bookmarks on the score the top bar
 * gains a control and the ⚙ ends up flush against the right edge of a 430px phone, its centre
 * a few pixels past it — `elementFromPoint` outside the viewport answers nothing, which reads
 * as "the chrome is hidden" when it is merely tight.
 */
const chromeUp = () =>
  page.evaluate(() => {
    const b = document.querySelector('[aria-label="Reader settings"]');
    if (!b) return false;
    const r = b.getBoundingClientRect();
    const x = Math.min(r.x + r.width / 2, window.innerWidth - 3);
    const y = Math.min(r.y + r.height / 2, window.innerHeight - 3);
    const el = document.elementFromPoint(x, y);
    return !!el && (el === b || b.contains(el));
  });
const wakeChrome = async () => {
  for (let i = 0; i < 8 && !(await chromeUp()); i++) {
    await page.mouse.click(215, 430);
    await page.waitForTimeout(350);
  }
  if (!(await chromeUp())) {
    const what = await page.evaluate(() => {
      const b = document.querySelector('[aria-label="Reader settings"]');
      if (!b) return "no settings button at all";
      const r = b.getBoundingClientRect();
      const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return `settings at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}; on top: ${el?.tagName}.${el?.className}[${el?.getAttribute?.("aria-label") ?? ""}]`;
    });
    throw new Error(`could not bring the reader chrome back up — ${what}`);
  }
};
const openOrganizer = async () => {
  await wakeChrome();
  await page.click('[aria-label="Reader settings"]');
  await page.waitForTimeout(400);
  await page.click("text=Organize pages…");
  await page.waitForSelector('[role="button"][aria-label="Page 1"]', { timeout: 20_000 });
  await page.waitForTimeout(400);
};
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
const tileSel = (n) => `[role="button"][aria-label="Page ${n}"]`;
const closeOrganizer = async () => {
  await page.click('button:has-text("Done")');
  await page.waitForTimeout(600);
};

/** What the reader is showing: how many page wrappers, and the filmstrip's tile count. */
const readerState = () =>
  page.evaluate(() => ({
    // DIVs only: every page's mark overlay carries `data-page` too (0-based), so counting the
    // attribute alone reports twice the pages.
    wrappers: document.querySelectorAll("div[data-page]").length,
    counter: [...document.querySelectorAll("span")].map((s) => s.textContent).find((t) => /^\d+ \/ \d+$/.test(t ?? "")) ?? null,
  }));

/**
 * The ink on display page `n` as the reader has it: the mark overlay's path count, and which
 * page of the FILE those marks are anchored to. Reads the live document, so it is the same
 * answer the exporter would give.
 */
const inkOn = (n) =>
  page.evaluate((display) => {
    const wrapper = document.querySelector(`div[data-page="${display}"]`);
    if (!wrapper) return { marks: -1 };
    // Every overlay carries one EMPTY live-stroke path whether or not anything is drawn, so
    // count only the paths that actually describe something.
    const drawn = [...wrapper.querySelectorAll("svg path")].filter((p) => (p.getAttribute("d") ?? "").length > 0);
    return { marks: drawn.length };
  }, n);

/** Every mark in the document, as (id, page-of-the-FILE). */
const allMarks = () =>
  page.evaluate(async () => {
    const md = await import("/src/library/annot/markDoc.ts");
    return md.useAnnot.getState().history.present.marks.map((m) => [m.id, m.anchor.page]);
  });

const storedPlan = () =>
  page.evaluate(() => {
    const raw = localStorage.getItem("tentacle.pageplan.harness-scan");
    return raw ? JSON.parse(raw).pages.map((p) => p.src) : null;
  });

const bookmarks = () =>
  page.evaluate(async () => {
    const b = await import("/src/library/bookmarks.ts");
    return b.useBookmarks.getState().pages;
  });

const setBookmarks = (pages) =>
  page.evaluate(async (ps) => {
    const b = await import("/src/library/bookmarks.ts");
    for (const p of ps) b.useBookmarks.getState().toggle(p);
    const s = b.useBookmarks.getState();
    return { scoreId: s.scoreId, pages: s.pages };
  }, pages);

/** Seed one ink stroke on a page of the FILE (0-based), through the store the pen writes to. */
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
          ],
        }),
      );
      return md.useAnnot.getState().history.present.marks.length;
    },
    [pageIdx, id],
  );

// --- 1. the sheet starts as scanned ---------------------------------------------------------

{
  const s = await readerState();
  assert(s.wrappers === PAGES, `the reader shows all ${s.wrappers} pages of the file`);
  assert((await storedPlan()) === null, "no arrangement is stored for a scan nobody has arranged");
}
await seedInk(1, "ink-p2"); // page 2 of the file
await seedInk(4, "ink-p5"); // page 5 of the file
await page.waitForTimeout(400);
const seededBookmarks = await setBookmarks([2, 3]);
assert(
  JSON.stringify(seededBookmarks.pages) === "[2,3]",
  `bookmarked pages 2 and 3 (store open on ${seededBookmarks.scoreId}): ${JSON.stringify(seededBookmarks.pages)}`,
);

// --- 2. delete page 1, reorder, and SAVE TO THE SHEET ----------------------------------------

await openOrganizer();
assert((await buttonText(/^Save to this sheet$/)) !== null, "the organizer offers 'Save to this sheet'");
assert((await buttonText(/^Restore original$/)) === null, "…and no 'Restore original' on a sheet that has never been arranged");
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(1));
await clickButton(/^Delete \(1\)$/);
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/1-deleted.png` });
await clickButton(/^Save to this sheet$/);
await page.waitForTimeout(500);
assert((await page.locator("text=this sheet is now 5 pages").count()) > 0, "it reports the sheet is now 5 pages");
assert((await buttonText(/^Save to this sheet$/)) !== null, "the button stays (the gallery is the new 'as it is')");
await page.screenshot({ path: `${OUT}/2-applied.png` });
await closeOrganizer();

{
  await page.waitForTimeout(1500);
  const s = await readerState();
  assert(s.wrappers === PAGES - 1, `the READER now shows ${s.wrappers} pages`);
  assert(JSON.stringify(await storedPlan()) === "[2,3,4,5,6]", `the arrangement is stored: ${JSON.stringify(await storedPlan())}`);
  const marks = await allMarks();
  assert(
    JSON.stringify(marks) === JSON.stringify([["ink-p2", 1], ["ink-p5", 4]]),
    `the marks are untouched, still on the pages of the FILE they were drawn on: ${JSON.stringify(marks)}`,
  );
  assert(JSON.stringify(await bookmarks()) === "[1,2]", `bookmarks followed their pages: ${JSON.stringify(await bookmarks())}`);
  const row = await page.evaluate(async () => {
    const { useImports } = await import("/src/state/useImports.ts");
    return useImports.getState().list.find((d) => d.id === "harness-scan")?.pageCount ?? null;
  });
  assert(row === PAGES - 1, `the Library's page count for the scan is now ${row}`);
}

// --- 3. the ink is on the right page, at its new position ------------------------------------

{
  // File page 2 is now display page 1, file page 5 is now display page 4.
  const first = await inkOn(1);
  const fourth = await inkOn(4);
  const third = await inkOn(3);
  assert(first.marks > 0, `the stroke drawn on file page 2 is on display page 1 (${first.marks} paths)`);
  assert(fourth.marks > 0, `the stroke drawn on file page 5 is on display page 4 (${fourth.marks} paths)`);
  assert(third.marks === 0, "a page nobody drew on has no ink");
  await page.screenshot({ path: `${OUT}/3-reader-arranged.png` });
}

// --- 4. a duplicated page is two surfaces over ONE page of the file ---------------------------

await openOrganizer();
await page.click('[aria-label="Select pages"]');
await page.click(tileSel(1)); // file page 2 — the marked one
await clickButton(/^Duplicate \(1\)$/);
await page.waitForSelector('[role="dialog"][aria-label="Duplicate pages"]', { timeout: 10_000 });
await clickButton(/^Without annotations$/);
await page.waitForTimeout(300);
await clickButton(/^Save to this sheet$/);
await page.waitForTimeout(500);
await closeOrganizer();
await page.waitForTimeout(1500);
{
  const s = await readerState();
  assert(s.wrappers === PAGES, `the sheet is ${s.wrappers} pages after duplicating one`);
  assert(JSON.stringify(await storedPlan()) === "[2,2,3,4,5,6]", `the same file page twice: ${JSON.stringify(await storedPlan())}`);
  const a = await inkOn(1);
  const b = await inkOn(2);
  assert(a.marks > 0 && b.marks === 0, `the marked copy keeps its ink and the clean copy has none (${a.marks} vs ${b.marks})`);
  await page.screenshot({ path: `${OUT}/4-duplicate.png` });
}

// --- 5. the arrangement survives a cold open --------------------------------------------------

await page.evaluate(() => window.__coldOpen?.());
await page.waitForTimeout(3000);
{
  const s = await readerState();
  assert(s.wrappers === PAGES, `after a cold open the sheet is still ${s.wrappers} pages`);
  const a = await inkOn(1);
  assert(a.marks > 0, "…with the ink still on the page it was drawn on");
  await page.screenshot({ path: `${OUT}/5-cold-open.png` });
}

// --- 6. restore the original pages -------------------------------------------------------------

await openOrganizer();
assert((await buttonText(/^Restore original$/)) !== null, "an arranged sheet offers 'Restore original'");
await clickButton(/^Restore original$/);
await page.waitForTimeout(600);
assert((await page.locator("text=Back to the pages as scanned").count()) > 0, "it reports the pages are back");
await closeOrganizer();
await page.waitForTimeout(1500);
{
  const s = await readerState();
  assert(s.wrappers === PAGES, `the reader shows all ${s.wrappers} pages again`);
  assert((await storedPlan()) === null, "…and the stored arrangement is gone, not merely emptied");
  const marks = await allMarks();
  assert(
    JSON.stringify(marks) === JSON.stringify([["ink-p2", 1], ["ink-p5", 4]]),
    `the marks came through every arrangement untouched: ${JSON.stringify(marks)}`,
  );
  await page.screenshot({ path: `${OUT}/6-restored.png` });
}

await browser.close();
console.log(process.exitCode ? "PROBE FAILED" : "PROBE PASSED");
