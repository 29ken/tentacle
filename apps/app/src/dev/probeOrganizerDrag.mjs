/**
 * DEV PROBE — the page organizer's drag: does the lifted page follow the finger?
 *
 *   npx vite --port 5241 --strictPort              # from apps/app
 *   node src/dev/probeOrganizerDrag.mjs [outDir]    # from apps/app
 *
 * WHY IT EXISTS: there is no jsdom here, so only `pageOrganizerDrag.ts`'s arithmetic can be
 * asserted in vitest. What this proves that a unit test cannot, with REAL input (chromium's
 * touch pipeline over CDP, so a swipe really scrolls and a lifted page really doesn't; webkit's
 * mouse, the phone's engine):
 *   • a press-hold lifts the page as a carried copy sitting exactly on its tile;
 *   • the copy tracks the finger 1:1 on every move, and the gallery live-reorders under it;
 *   • releasing puts it down where it was carried, without toggling that page's selection;
 *   • a swipe on a thumbnail scrolls the gallery instead of lifting anything;
 *   • parking the carried page in the bottom band auto-scrolls the gallery;
 *   • a quick tap still selects.
 * Prints one `ok`/`FAIL` line per check and exits non-zero on any FAIL.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const PORT = process.env.PORT ?? 5241;
const URL = `http://localhost:${PORT}/organizer-harness.html?pages=24`;
const OUT = process.argv[2] ?? "/tmp/organizer-drag";
mkdirSync(OUT, { recursive: true });

const ok = (m) => console.log(`ok   ${m}`);
const fail = (m) => {
  console.log(`FAIL ${m}`);
  process.exitCode = 1;
};
const assert = (c, m) => (c ? ok(m) : fail(m));
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;

const order = (page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-pkey]")].map((e) => e.dataset.pkey));
const rect = (page, key) =>
  page.evaluate((k) => {
    const r = document.querySelector(`[data-pkey="${k}"]`).getBoundingClientRect();
    return { left: r.left, top: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  }, key);
const ghost = (page) =>
  page.evaluate(() => {
    const g = document.querySelector("[data-carry]");
    if (!g) return null;
    const r = g.getBoundingClientRect();
    const tile = document.querySelector(`[data-pkey="${g.dataset.carry}"]`);
    return { key: g.dataset.carry, left: r.left, top: r.top, w: r.width, h: r.height, tileOpacity: getComputedStyle(tile).opacity };
  });
const grid = (page) =>
  page.evaluate(() => {
    const g = document.querySelector("[data-pkey]").parentElement;
    const r = g.getBoundingClientRect();
    return { scrollTop: g.scrollTop, top: r.top, bottom: r.bottom };
  });
const setScroll = (page, y) =>
  page.evaluate((v) => {
    document.querySelector("[data-pkey]").parentElement.scrollTop = v;
  }, y);
// A selected tile wears the accent border (its ✓ badge is the same signal, read less brittly).
const checked = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-pkey]")]
      .filter((e) => getComputedStyle(e).borderTopColor === "rgb(76, 154, 255)")
      .map((e) => e.dataset.pkey),
  );

// ---------------------------------------------------------------------------------------------
// Chromium, real touch input over CDP (phone-sized).
// ---------------------------------------------------------------------------------------------
{
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });

  await page.goto(URL);
  await page.waitForFunction(() => document.querySelectorAll("[data-pkey]").length === 24);
  await page.waitForTimeout(300);
  console.log("── chromium / touch");

  // A. hold → lift → carry over p3 → drop.
  {
    const r1 = await rect(page, "p1");
    const r3 = await rect(page, "p3");
    await touch("touchStart", r1.cx, r1.cy);
    await page.waitForTimeout(340); // the hold (180 ms) + the slot's opacity transition (120 ms)
    let g = await ghost(page);
    assert(g?.key === "p1", "press-hold lifts p1 as a carried copy");
    assert(g && near(g.left, r1.left) && near(g.top, r1.top) && near(g.w, r1.w), "the copy starts exactly on p1's tile (no jump)");
    assert(g?.tileOpacity === "0.3", "p1's tile dims into a slot");
    let tracked = 0;
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const x = r1.cx + ((r3.cx - r1.cx) * i) / steps;
      const y = r1.cy + ((r3.cy - r1.cy) * i) / steps + 6 * Math.sin(i); // a wobbly finger
      await touch("touchMove", x, y);
      await page.waitForTimeout(30);
      g = await ghost(page);
      const expL = r1.left + (x - r1.cx);
      const expT = r1.top + (y - r1.cy);
      if (g && near(g.left, expL) && near(g.top, expT)) tracked++;
      else fail(`move ${i}: copy at (${g?.left?.toFixed(1)}, ${g?.top?.toFixed(1)}) expected (${expL.toFixed(1)}, ${expT.toFixed(1)})`);
    }
    assert(tracked === steps, `the copy tracked the finger 1:1 on ${tracked}/${steps} moves`);
    let ord = await order(page);
    assert(ord[2] === "p1" && ord[0] === "p2" && ord[1] === "p3", `gallery live-reordered under it: ${ord.slice(0, 4).join(" ")}`);
    await page.screenshot({ path: `${OUT}/mid-drag.png` });
    await touch("touchEnd");
    await page.waitForTimeout(150);
    assert((await ghost(page)) === null, "release puts the copy down");
    ord = await order(page);
    assert(ord.slice(0, 4).join(" ") === "p2 p3 p1 p4", `order committed: ${ord.slice(0, 4).join(" ")}`);
    assert((await checked(page)).length === 0, "the drop did not toggle a selection");
  }

  // B. swipe on a thumbnail (no hold) scrolls the gallery and lifts nothing.
  {
    await setScroll(page, 0);
    const r = await rect(page, "p5");
    const before = await grid(page);
    const ordBefore = await order(page);
    await touch("touchStart", r.cx, r.cy);
    for (let i = 1; i <= 8; i++) {
      await touch("touchMove", r.cx, r.cy - 18 * i);
      await page.waitForTimeout(16);
    }
    await touch("touchEnd");
    await page.waitForTimeout(400);
    const after = await grid(page);
    assert(after.scrollTop > before.scrollTop + 40, `a swipe on a thumbnail scrolls the gallery (${before.scrollTop} → ${after.scrollTop})`);
    assert((await ghost(page)) === null, "the swipe never lifted a page");
    assert((await order(page)).join() === ordBefore.join(), "and left the order alone");
  }

  // C. carrying a page into the bottom band auto-scrolls the gallery.
  {
    await setScroll(page, 0);
    await page.waitForTimeout(100);
    const r = await rect(page, "p2");
    const g0 = await grid(page);
    await touch("touchStart", r.cx, r.cy);
    await page.waitForTimeout(260);
    assert((await ghost(page))?.key === "p2", "lifted p2 for the auto-scroll run");
    await touch("touchMove", r.cx, g0.bottom - 10);
    await page.waitForTimeout(700);
    const g1 = await grid(page);
    const carried = await ghost(page);
    assert(g1.scrollTop > 150, `parking in the bottom band auto-scrolled the gallery (${g0.scrollTop} → ${g1.scrollTop})`);
    assert(carried?.key === "p2", "…and the page is still carried");
    assert(carried && near(carried.left, r.left + 0) && near(carried.top, r.top + (g0.bottom - 10 - r.cy)), "…still under the finger while the gallery moves");
    await page.screenshot({ path: `${OUT}/auto-scroll.png` });
    await touch("touchEnd");
    await page.waitForTimeout(150);
    const ord = await order(page);
    assert(ord.indexOf("p2") > 3, `p2 was carried down the document: now at index ${ord.indexOf("p2")}`);
  }

  // D. a quick tap selects — but only in Select mode; browsing never ticks a page by accident.
  {
    await setScroll(page, 0);
    await page.waitForTimeout(100);
    const r = await rect(page, "p4");
    await touch("touchStart", r.cx, r.cy);
    await page.waitForTimeout(40);
    await touch("touchEnd");
    await page.waitForTimeout(150);
    assert((await checked(page)).length === 0, "a quick tap while browsing selects nothing");
    await page.click('[aria-label="Select pages"]');
    await page.waitForTimeout(100);
    await touch("touchStart", r.cx, r.cy);
    await page.waitForTimeout(40);
    await touch("touchEnd");
    await page.waitForTimeout(150);
    assert((await checked(page)).join() === "p4", "in Select mode a quick tap selects the page");
    await touch("touchStart", r.cx, r.cy);
    await page.waitForTimeout(40);
    await touch("touchEnd");
    await page.waitForTimeout(150);
    assert((await checked(page)).length === 0, "tapping again clears it");
    await page.click('[aria-label="Stop selecting"]');
    await page.waitForTimeout(100);
    assert((await page.locator('[aria-label="Select pages"]').count()) === 1, "Cancel leaves Select mode");
  }

  await browser.close();
}

// ---------------------------------------------------------------------------------------------
// WebKit (the phone's engine), mouse: travel lifts at once, the copy follows the cursor.
// ---------------------------------------------------------------------------------------------
{
  const browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 820, height: 1100 } });
  await page.goto(URL);
  await page.waitForFunction(() => document.querySelectorAll("[data-pkey]").length === 24);
  await page.waitForTimeout(300);
  console.log("── webkit / mouse");

  const r1 = await rect(page, "p1");
  const r6 = await rect(page, "p6");
  await page.mouse.move(r1.cx, r1.cy);
  await page.mouse.down();
  await page.mouse.move(r1.cx + 8, r1.cy + 3);
  await page.waitForTimeout(60);
  let g = await ghost(page);
  assert(g?.key === "p1", "a short mouse travel lifts p1 straight away");
  // The lift happens where the cursor IS after that travel, and the copy rises off the tile
  // without jumping — so from here on it is measured against the lift point, not the press.
  const grabX = r1.cx + 8;
  const grabY = r1.cy + 3;
  assert(g && near(g.left, r1.left) && near(g.top, r1.top), "the copy rises exactly off its tile");
  const steps = 10;
  let tracked = 0;
  for (let i = 1; i <= steps; i++) {
    const x = grabX + ((r6.cx - grabX) * i) / steps;
    const y = grabY + ((r6.cy - grabY) * i) / steps;
    await page.mouse.move(x, y);
    await page.waitForTimeout(30);
    g = await ghost(page);
    if (g && near(g.left, r1.left + (x - grabX)) && near(g.top, r1.top + (y - grabY))) tracked++;
    else fail(`webkit move ${i}: copy at (${g?.left?.toFixed(1)}, ${g?.top?.toFixed(1)})`);
  }
  assert(tracked === steps, `the copy tracked the cursor on ${tracked}/${steps} moves`);
  let ord = await order(page);
  assert(ord[5] === "p1", `live-reordered p1 to p6's slot: ${ord.slice(0, 7).join(" ")}`);
  await page.screenshot({ path: `${OUT}/webkit-mid-drag.png` });
  await page.mouse.up();
  await page.waitForTimeout(150);
  assert((await ghost(page)) === null, "release puts the copy down");
  ord = await order(page);
  assert(ord.slice(0, 7).join(" ") === "p2 p3 p4 p5 p6 p1 p7", `order committed: ${ord.slice(0, 7).join(" ")}`);
  assert((await checked(page)).length === 0, "the drop did not toggle a selection");

  // A plain click (no travel) selects — once Select mode is on; browsing never ticks a page.
  const r2 = await rect(page, "p2");
  await page.mouse.click(r2.cx, r2.cy);
  await page.waitForTimeout(100);
  assert((await checked(page)).length === 0, "a plain click while browsing selects nothing");
  await page.click('[aria-label="Select pages"]');
  await page.waitForTimeout(100);
  await page.mouse.click(r2.cx, r2.cy);
  await page.waitForTimeout(100);
  assert((await checked(page)).join() === "p2", "in Select mode a plain click selects");

  await browser.close();
}

console.log(process.exitCode ? "PROBE FAILED" : "PROBE PASSED");
