/**
 * DEV PROBE — the rapid-rotation stale-layout bug: rotate fast and the sheet stops fitting
 * the screen (landscape shows a portrait-built page shifted down with its bottom half gone;
 * portrait shows a landscape-built spread, shrunken, with page 2 visible).
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeRotateStale.mjs
 *
 * WHAT IT RE-ENACTS. On device the rotation is an ANIMATION: WKWebView delivers the final
 * orientation's `resize` while the reader's host still measures the previous orientation, and
 * the box catches up frames later with no further event whose dimensions differ from state. The
 * reader then holds a layout built for a box that no longer exists, for ever. The probe spaces
 * that same timeline out so it is deterministic in a desktop engine:
 *
 *   1. build at orientation A and wait for it to settle;
 *   2. dispatch a `resize` whose innerWidth/innerHeight READ as orientation B while the real box
 *      is still A (exactly the early event of a rotation) — the pre-fix reader consumes B into
 *      state and rebuilds from the still-A box;
 *   3. flip the REAL viewport to B — the browser's own `resize` now carries dimensions equal to
 *      state, so nothing in the pre-fix reader ever rebuilds again: layout A, window B. Stale.
 *
 * PASS = after step 3 every screen div measures exactly the host box and holds the number of
 * pages that orientation calls for (2 sideways, 1 upright), in both directions, plus a rapid
 * multi-flip sanity run and a no-pointless-rebuild check (a resize event carrying the CURRENT
 * dimensions must not tear the layout down — the keyboard guarantee).
 */
import { webkit } from "playwright";

const PORTRAIT = { width: 414, height: 896 };
const LANDSCAPE = { width: 896, height: 414 };
const PAGES = 6;

/** What is actually on glass: the host box and each screen's box + page count. */
const measure = () => {
  const w0 = document.querySelector("[data-page]");
  if (!w0) return { err: "no wrappers" };
  const screen = w0.parentElement;
  const host = screen?.parentElement;
  if (!screen || !host) return { err: "no host" };
  return {
    host: { w: host.clientWidth, h: host.clientHeight },
    screens: [...host.children].map((s) => ({
      w: s.offsetWidth,
      h: s.offsetHeight,
      pages: [...s.children].filter((c) => c.dataset && c.dataset.page).length,
    })),
    inner: { w: window.innerWidth, h: window.innerHeight },
  };
};

/** Does the layout fit the box it is living in? */
const judge = (m) => {
  if (m.err) return m.err;
  const per = m.host.w > m.host.h ? 2 : 1;
  const bad = m.screens.filter(
    (s, i) =>
      s.w !== m.host.w ||
      s.h !== m.host.h ||
      // every screen holds `per` pages except a short last one
      (i < m.screens.length - 1 ? s.pages !== per : s.pages < 1 || s.pages > per),
  );
  return bad.length === 0 ? null : `stale: host ${m.host.w}x${m.host.h}, screens ${m.screens.map((s) => `${s.w}x${s.h}(${s.pages}p)`).join(" ")}`;
};

/** Fire a resize whose inner dimensions read as `dims` while the real box stays put. */
const fakeEarlyResize = ([w, h]) => {
  // innerWidth/innerHeight are OWN accessors on the WebKit global — save each descriptor and
  // put it back, or the shadow's removal deletes the native accessor with it and every later
  // read comes back undefined (which itself forces rebuilds and masks the bug under test).
  const shadow = (name, v) => {
    const orig = Object.getOwnPropertyDescriptor(window, name);
    Object.defineProperty(window, name, { configurable: true, get: () => v });
    return () => {
      if (orig) Object.defineProperty(window, name, orig);
      else delete window[name];
    };
  };
  const restores = [shadow("innerWidth", w), shadow("innerHeight", h)];
  window.dispatchEvent(new Event("resize"));
  for (const r of restores) r();
};

const run = async () => {
  const browser = await webkit.launch();
  let failures = 0;
  const report = (label, verdict) => {
    console.log(`${verdict ? "FAIL" : "PASS"}  ${label}${verdict ? ` — ${verdict}` : ""}`);
    if (verdict) failures++;
  };

  const open = async (viewport) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 3, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:5199/pdf-harness.html?pages=${PAGES}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
      timeout: 120000,
    });
    await page.waitForTimeout(800); // let the first build settle completely
    return { ctx, page };
  };

  const settleAndJudge = async (page, label) => {
    await page.waitForTimeout(1500); // room for any rebuild the reader decides to run
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
      timeout: 30000,
    });
    report(label, judge(await page.evaluate(measure)));
  };

  // --- direction 1: the landscape symptom (portrait-built layout stuck sideways) -----------
  {
    const { ctx, page } = await open(PORTRAIT);
    report("build upright", judge(await page.evaluate(measure)));
    await page.evaluate(fakeEarlyResize, [LANDSCAPE.width, LANDSCAPE.height]);
    await page.waitForTimeout(1000); // the pre-fix reader rebuilds here, from the still-upright box
    await page.setViewportSize(LANDSCAPE);
    await settleAndJudge(page, "rotate upright→sideways with an early resize event");
    await ctx.close();
  }

  // --- direction 2: the portrait symptom (landscape spread stuck upright) ------------------
  {
    const { ctx, page } = await open(LANDSCAPE);
    report("build sideways", judge(await page.evaluate(measure)));
    await page.evaluate(fakeEarlyResize, [PORTRAIT.width, PORTRAIT.height]);
    await page.waitForTimeout(1000);
    await page.setViewportSize(PORTRAIT);
    await settleAndJudge(page, "rotate sideways→upright with an early resize event");
    await ctx.close();
  }

  // --- rapid back-and-forth, no fakery: must converge on the final orientation -------------
  {
    const { ctx, page } = await open(PORTRAIT);
    for (let i = 0; i < 5; i++) {
      await page.setViewportSize(i % 2 ? PORTRAIT : LANDSCAPE);
      await page.waitForTimeout(60);
    }
    await page.setViewportSize(PORTRAIT);
    await settleAndJudge(page, "rapid multi-flip converges");
    await ctx.close();
  }

  // --- the keyboard guarantee: a resize carrying CURRENT dimensions must not rebuild -------
  {
    const { ctx, page } = await open(PORTRAIT);
    await page.evaluate(() => {
      const w0 = document.querySelector("[data-page]");
      w0.parentElement.dataset.probeMark = "1"; // a rebuild replaces every screen, losing this
    });
    await page.evaluate(fakeEarlyResize, [PORTRAIT.width, PORTRAIT.height]);
    await page.waitForTimeout(1200);
    const kept = await page.evaluate(
      () => !!document.querySelector('[data-probe-mark="1"]'),
    );
    report("same-size resize event does not tear the layout down", kept ? null : "layout was rebuilt");
    await ctx.close();
  }

  await browser.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
};

run().catch((e) => {
  console.error(e);
  process.exit(2);
});
