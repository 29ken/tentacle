/**
 * DEV PROBE — the page-turn's cloned canvases must hand their pixels back.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeFlipCanvasRelease.mjs
 *
 * WHAT IT CHECKS, AND WHY NOTHING ELSE CAN. A `book` turn paints a layer of CLONES over the
 * reader, and `cloneWithPixels` gives every cloned `<canvas>` a brand-new full-resolution backing
 * store (~20MB a page, up to two a turn). Detaching those clones — a bare `replaceChildren` —
 * does not free the memory on iOS: WKWebView keeps a detached canvas charged against the tab
 * until a GC that routinely lands after the jetsam killer. So the leak is invisible to every
 * DOM assertion (the clones are gone from the document either way) and to vitest (no layout, no
 * canvas). What IS observable is the backing store itself: a canvas whose pixels were handed back
 * reads `width === 0`.
 *
 * So the probe holds a JS reference to each cloned canvas while the scene is up — the same
 * reference WebKit would be holding — and asserts it has been zeroed by the time the scene is
 * gone. It covers the teardown paths that free clones: the turn that LANDS (`clear`), a
 * sequence of turns, and — the one that used to free nothing — the reader UNMOUNTING with a
 * turn still in the air.
 *
 * A page that has settled onto its raster `<img>` clones no canvas at all, so the probe seeds a
 * canvas into the live pages first — otherwise the assertion could pass by finding nothing, which
 * is exactly the failure mode a memory probe must not have. It reports the count it checked.
 */
import { webkit } from "playwright";

const LANDSCAPE = { width: 896, height: 414 };

/**
 * In-page: put a real canvas inside every page element, so the turn's clones must carry one.
 * Sized like a page render, and painted, so a clone is a genuine allocation and not a 0x0 stub.
 */
const seedCanvases = () => {
  let n = 0;
  for (const page of document.querySelectorAll("[data-page]")) {
    const c = document.createElement("canvas");
    c.width = 900;
    c.height = 1200;
    const ctx = c.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#c33";
      ctx.fillRect(0, 0, 900, 1200);
    }
    c.setAttribute("data-probe-seed", "1");
    c.style.position = "absolute";
    c.style.left = "0";
    c.style.top = "0";
    c.style.width = "10px";
    c.style.height = "10px";
    page.appendChild(c);
    n++;
  }
  return n;
};

/** In-page: the flip layer, by the same signature probeFlipFaces uses. */
const findLayer = () =>
  [...document.querySelectorAll("div")].find((d) => d.style.perspective && d.style.zIndex === "1001");

/**
 * In-page: grab (and KEEP) every canvas currently in the flip layer. Returns how many were
 * captured and how many of those still hold pixels right now — they should all be live at this
 * point, since the scene is on screen.
 */
const captureCloneCanvases = ([findLayerSrc]) => {
  const layer = new Function(`return (${findLayerSrc})()`)();
  if (!layer) return { err: "no flip layer" };
  const held = [...layer.querySelectorAll("canvas")];
  window.__probeHeld = (window.__probeHeld || []).concat(held);
  return {
    captured: held.length,
    liveNow: held.filter((c) => c.width > 0 && c.height > 0).length,
    seeded: held.filter((c) => c.hasAttribute("data-probe-seed")).length,
  };
};

/** In-page: of everything captured so far, how much still holds a backing store? */
const checkReleased = () => {
  const held = window.__probeHeld || [];
  const stillCharged = held.filter((c) => c.width > 0 || c.height > 0);
  return {
    total: held.length,
    charged: stillCharged.length,
    // Rough megabytes still resident, at 4 bytes a pixel — the number that matters on a phone.
    chargedMb: Math.round(
      stillCharged.reduce((mb, c) => mb + (c.width * c.height * 4) / 1e6, 0),
    ),
    attached: held.filter((c) => c.isConnected).length,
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

  const seeded = await page.evaluate(seedCanvases);
  console.log(`seeded ${seeded} canvases into live pages (900x1200 each)`);

  const y = LANDSCAPE.height / 2;
  const dragHold = async (x0, x1, steps = 12) => {
    await page.mouse.move(x0, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y);
      await page.waitForTimeout(12);
    }
    await page.waitForTimeout(60);
  };

  // --- 1. a turn that LANDS: the scene is torn down by `clear` ----------------------------
  await dragHold(780, 420);
  const armed = await page.evaluate(captureCloneCanvases, [`${findLayer}`]);
  if (armed.err) {
    report("scene armed with clone canvases", armed.err);
  } else {
    console.log(
      `captured ${armed.captured} clone canvases (${armed.seeded} seeded, ${armed.liveNow} holding pixels while on screen)`,
    );
    // The whole probe is vacuous if the layer carried no canvas — say so loudly.
    report(
      "the turn's clones actually carry canvases (probe is not vacuous)",
      armed.captured > 0 ? null : "the flip layer held NO canvas — nothing was under test",
    );
    report(
      "clone canvases hold their pixels while the scene is on screen",
      armed.liveNow === armed.captured
        ? null
        : `${armed.captured - armed.liveNow} of ${armed.captured} were already empty`,
    );
  }
  await page.mouse.up();
  await page.waitForTimeout(900); // let the leaf land and the layer come down

  const afterLand = await page.evaluate(checkReleased);
  report(
    "every cloned canvas is released after the turn LANDS",
    afterLand.charged === 0
      ? null
      : `${afterLand.charged}/${afterLand.total} still charged (~${afterLand.chargedMb}MB), ${afterLand.attached} still attached`,
  );

  // --- 2. a turn ARMING over the previous scene: the build's own drop ---------------------
  await dragHold(780, 500);
  const armed2 = await page.evaluate(captureCloneCanvases, [`${findLayer}`]);
  await page.mouse.up();
  await page.waitForTimeout(300);
  // Arm a third turn. NOTE this does not isolate `build`'s own dropScene: the reader calls
  // clear() on pointerdown, so the layer is already empty by the time build runs. Its drop is
  // defensive, and what this leg actually proves is that turning repeatedly banks nothing.
  await dragHold(780, 560, 6);
  const afterRearm = await page.evaluate(checkReleased);
  await page.mouse.up();
  await page.waitForTimeout(900);

  if (!armed2.err) {
    console.log(`captured ${armed2.captured} more clone canvases on the second turn`);
  }
  const finalCheck = await page.evaluate(checkReleased);
  report(
    "no cloned canvas survives a sequence of turns",
    finalCheck.charged === 0
      ? null
      : `${finalCheck.charged}/${finalCheck.total} still charged (~${finalCheck.chargedMb}MB)`,
  );
  console.log(
    `after re-arm: ${afterRearm.charged}/${afterRearm.total} charged; final: ${finalCheck.charged}/${finalCheck.total}`,
  );

  // --- 3. the reader UNMOUNTING mid-turn ---------------------------------------------------
  //
  // The teardown that matters most for memory, and the one that used to free nothing: the
  // reader's unmount cleanup calls clear(), but clear() reached the layer through the reader's
  // refs — and React nulls those before passive cleanups run, so it found nothing to drop.
  // __coldOpen unmounts and remounts the reader, exactly as closing it would.
  await page.evaluate(seedCanvases);
  await dragHold(780, 470);
  const armed3 = await page.evaluate(captureCloneCanvases, [`${findLayer}`]);
  if (!armed3.err) {
    console.log(`captured ${armed3.captured} clone canvases with a turn in the air`);
  }
  await page.evaluate(() => window.__coldOpen?.());
  await page.waitForTimeout(1200);
  const afterUnmount = await page.evaluate(checkReleased);
  report(
    "clones are released when the reader unmounts mid-turn",
    afterUnmount.charged === 0
      ? null
      : `${afterUnmount.charged}/${afterUnmount.total} still charged (~${afterUnmount.chargedMb}MB) after unmount`,
  );

  await ctx.close();
  await browser.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
