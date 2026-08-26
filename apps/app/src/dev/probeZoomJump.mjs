/**
 * DEV PROBE — a programmatic page jump taken while ZOOMED must land at fit.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeZoomJump.mjs
 *
 * THE BUG. Zoom is a CSS transform on the one screen on view, and the reader relies on scrolling
 * being locked off fit to know that "the zoomed screen" and "the screen on view" are the same
 * element. A filmstrip tap, a bookmark or a recording scrolls the host DIRECTLY, straight past
 * that lock — so the source screen was left at 2.5×, `scrollLocked` stayed true (touch-action:
 * none, i.e. swipes no longer turn pages), and the reader arrived at a destination drawn at fit
 * while the zoom state still said 2.5×. The next single touch then slammed the new screen to
 * 2.5× at the old offset. Only a double-tap dug it out.
 *
 * WHAT IT ASSERTS after a jump taken while zoomed:
 *   1. no screen in the reader still carries a transform,
 *   2. the scroll lock is off again (snapping restored — the mode-independent tell),
 *   3. a following swipe actually turns the page — the user-visible symptom,
 *   4. and the reader really was zoomed beforehand, so the run is not vacuous.
 *
 * Pinches are driven as raw touch input through CDP-free playwright touchscreen APIs are not
 * enough for two fingers, so the pinch is synthesised as two pointer streams via page.evaluate
 * dispatching real PointerEvents — the same path the reader's own handlers listen on.
 */
import { webkit } from "playwright";

const LANDSCAPE = { width: 896, height: 414 };

/** In-page: dispatch a two-finger pinch-out on the reader surface, then release. */
const pinchOut = async ([cx, cy, steps]) => {
  const target = document.elementFromPoint(cx, cy);
  if (!target) return { err: "nothing at the pinch point" };
  const send = (type, id, x, y, buttons) => {
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerId: id,
        pointerType: "touch",
        isPrimary: id === 1,
        clientX: x,
        clientY: y,
        buttons,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };
  const gap0 = 40;
  send("pointerdown", 1, cx - gap0, cy, 1);
  send("pointerdown", 2, cx + gap0, cy, 1);
  for (let i = 1; i <= steps; i++) {
    const gap = gap0 + (120 * i) / steps;
    send("pointermove", 1, cx - gap, cy, 1);
    send("pointermove", 2, cx + gap, cy, 1);
    await new Promise((r) => requestAnimationFrame(r));
  }
  const gap = gap0 + 120;
  send("pointerup", 1, cx - gap, cy, 0);
  send("pointerup", 2, cx + gap, cy, 0);
  return { ok: true };
};

/** In-page: what the reader's zoom/scroll state looks like from the DOM alone. */
const readState = () => {
  const host = document.querySelector("[data-reader-host]") ||
    // Fall back to the scroller that holds the pages.
    [...document.querySelectorAll("div")].find(
      (d) => d.scrollWidth > d.clientWidth + 4 && d.querySelector("[data-page]"),
    );
  const screens = [...document.querySelectorAll("[data-page]")].map((p) => p.parentElement);
  const uniq = [...new Set(screens.filter(Boolean))];
  const transformed = uniq
    .map((s, i) => ({ i, t: s.style.transform }))
    .filter((s) => s.t && s.t !== "none" && s.t !== "");
  return {
    transformedCount: transformed.length,
    transforms: transformed.slice(0, 3).map((s) => s.t),
    touchAction: host ? getComputedStyle(host).touchAction : "no-host",
    snap: host ? getComputedStyle(host).scrollSnapType : "no-host",
    scrollLeft: host ? Math.round(host.scrollLeft) : -1,
    scrollTop: host ? Math.round(host.scrollTop) : -1,
  };
};

const run = async () => {
  const browser = await webkit.launch();
  let failures = 0;
  const report = (label, verdict) => {
    console.log(`${verdict ? "FAIL" : "PASS"}  ${label}${verdict ? ` — ${verdict}` : ""}`);
    if (verdict) failures++;
  };

  const ctx = await browser.newContext({
    viewport: LANDSCAPE,
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  // `book` so the reader owns the page turn (handTurn): a synthetic mouse drag can then page,
  // the way probeFlipFaces drives it. Native scrolling ignores a mouse drag entirely, which
  // would make the final "a swipe still turns the page" assertion meaningless.
  //
  // NOTE the second leg below deliberately runs the DEFAULT anim instead, because that is the
  // one that scrolls smoothly — see runSmoothBookmarkLeg.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("tentacle.reader.pageAnim", "book");
    } catch {}
  });
  await page.goto("http://localhost:5199/pdf-harness.html?pages=8", {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
    timeout: 120000,
  });
  await page.waitForTimeout(900);

  // --- zoom in ---------------------------------------------------------------------------
  await page.evaluate(pinchOut, [LANDSCAPE.width / 2, LANDSCAPE.height / 2, 14]);
  await page.waitForTimeout(400);
  const zoomed = await page.evaluate(readState);
  console.log("after pinch:", JSON.stringify(zoomed));
  report(
    "the pinch actually zoomed a screen (probe is not vacuous)",
    zoomed.transformedCount > 0 ? null : "no screen carries a transform — nothing was under test",
  );
  if (zoomed.transformedCount === 0) {
    await ctx.close();
    await browser.close();
    console.log("\nSKIPPED — could not zoom in this engine; probe inconclusive");
    process.exit(2);
  }

  // --- jump via the filmstrip while still zoomed ------------------------------------------
  // The chrome auto-hides after CHROME_AUTOHIDE_MS, so summon it with a real tap if the tiles
  // are not up, and fail loudly rather than silently clicking nothing.
  const tile = page.locator('button[aria-label="Page 6"]');
  for (let attempt = 0; attempt < 3 && (await tile.count()) === 0; attempt++) {
    await page.mouse.click(LANDSCAPE.width / 2, LANDSCAPE.height / 2);
    await page.waitForTimeout(500);
  }
  const haveTile = (await tile.count()) > 0;
  report(
    "the filmstrip tile is reachable (probe can actually jump)",
    haveTile ? null : "no 'Page 6' tile — the chrome never came up, nothing was clicked",
  );
  if (!haveTile) {
    await ctx.close();
    await browser.close();
    console.log("\nINCONCLUSIVE — could not reach the filmstrip");
    process.exit(2);
  }
  const beforeJump = (await page.evaluate(readState)).scrollLeft;
  await tile.click({ force: true });
  await page.waitForTimeout(1400);
  const movedTo = (await page.evaluate(readState)).scrollLeft;
  report(
    "the jump actually navigated (precondition)",
    movedTo !== beforeJump ? null : `scroll never left ${beforeJump} — goToPage did not run`,
  );

  const landed = await page.evaluate(readState);
  console.log("after jump:", JSON.stringify(landed));

  report(
    "no screen is left transformed after the jump",
    landed.transformedCount === 0
      ? null
      : `${landed.transformedCount} still transformed: ${landed.transforms.join(" ")}`,
  );
  // `scrollLocked` is what a stranded zoom leaves stuck, and SNAPPING is its mode-independent
  // tell: pagesStyle turns snapping off only while locked. touch-action is not usable here —
  // `book` sets it to none whatever the zoom, because the reader owns the turn (handTurn).
  report(
    "scroll snapping is restored (the zoom lock is off)",
    landed.snap && landed.snap !== "none"
      ? null
      : `scroll-snap is "${landed.snap}" — the reader is still locked to a zoom it is not showing`,
  );

  // --- and prove the symptom is gone: a swipe turns the page ------------------------------
  const before = landed.scrollLeft;
  const y = LANDSCAPE.height / 2;
  await page.mouse.move(760, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(760 - 60 * i, y);
    await page.waitForTimeout(12);
  }
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const after = await page.evaluate(readState);
  report(
    "a swipe after the jump still turns the page",
    after.scrollLeft !== before
      ? null
      : `scroll never moved (${before} -> ${after.scrollLeft}); the reader is wedged`,
  );
  report(
    "the swipe did not resurrect a transform",
    after.transformedCount === 0
      ? null
      : `${after.transformedCount} transformed after the swipe: ${after.transforms.join(" ")}`,
  );

  await ctx.close();

  // --- LEG 2: the SMOOTH jump (default anim), which the filmstrip never exercises ----------
  //
  // The filmstrip warps (`behavior: "auto"`, synchronous), and `book` hands the jump to the
  // flip instead of scrolling. A bookmark jump in the DEFAULT anim is the only path that both
  // scrolls and does it smoothly — and it is the one where returning to fit could fight the
  // scroller: leaving fit turns scroll-snapping off, coming back turns it on again, and this
  // file has prior form for WebKit re-snapping to the nearest page when snapping is restored
  // under a scroll that is still animating.
  const ctx2 = await browser.newContext({
    viewport: LANDSCAPE,
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  const page2 = await ctx2.newPage();
  // Seed the bookmark rather than clicking for one: driving the star through the auto-hiding
  // chrome was the flakiest part of this probe, and the bookmark is not what is under test.
  await page2.addInitScript(() => {
    try {
      localStorage.setItem("tentacle.bookmarks.harness-scan", JSON.stringify([6]));
    } catch {}
  });
  await page2.goto("http://localhost:5199/pdf-harness.html?pages=8", {
    waitUntil: "domcontentloaded",
  });
  await page2.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
    timeout: 120000,
  });
  await page2.waitForTimeout(900);

  const wake = async () => {
    for (let i = 0; i < 3; i++) {
      if ((await page2.locator('button[aria-label="Bookmark this page"]').count()) > 0) return;
      await page2.mouse.click(LANDSCAPE.width / 2, LANDSCAPE.height / 2);
      await page2.waitForTimeout(500);
    }
  };

  // Page 6 is bookmarked (seeded above) and we start at page 1, so "next bookmark" is a real,
  // enabled, SMOOTH jump — the one path neither the filmstrip (warp) nor `book` (flip) takes.
  await wake();
  const atHome = await page2.evaluate(readState);
  await page2.evaluate(pinchOut, [LANDSCAPE.width / 2, LANDSCAPE.height / 2, 14]);
  await page2.waitForTimeout(400);
  const zoomed2 = await page2.evaluate(readState);
  report(
    "leg 2: zoomed before the smooth jump (not vacuous)",
    zoomed2.transformedCount > 0 ? null : "could not zoom",
  );

  await wake();
  const nextMark = page2.locator('button[aria-label="Next bookmark"]');
  const haveMark = (await nextMark.count()) > 0 && (await nextMark.isEnabled());
  report(
    "leg 2: a bookmark jump is available",
    haveMark ? null : "no enabled 'Next bookmark' — cannot drive the smooth path",
  );
  if (haveMark) {
    await nextMark.click({ force: true });
    // Smooth scrolling needs time to travel AND to be fought over, if it is going to be.
    await page2.waitForTimeout(2500);
    const after2 = await page2.evaluate(readState);
    console.log("leg 2 after bookmark jump:", JSON.stringify(after2), "| home was", atHome.scrollLeft);
    report(
      "leg 2: the smooth jump actually ARRIVED (no re-snap back)",
      after2.scrollLeft !== atHome.scrollLeft
        ? null
        : `scroll returned to where it started (${after2.scrollLeft}) — the jump was snapped back`,
    );
    report(
      "leg 2: no screen left transformed",
      after2.transformedCount === 0
        ? null
        : `${after2.transformedCount} still transformed: ${after2.transforms.join(" ")}`,
    );
  }
  await ctx2.close();

  await browser.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
