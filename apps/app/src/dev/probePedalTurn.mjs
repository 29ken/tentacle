/**
 * DEV PROBE — does a page-turner pedal actually turn the page?
 *
 *   npx vite --port 5207 --strictPort         # from apps/app
 *   node src/dev/probePedalTurn.mjs webkit
 *
 * WHY THIS IS A FAITHFUL TEST OF THE HARDWARE. A Bluetooth page turner is a Bluetooth *keyboard*
 * (see `library/reader/pagePedal.ts`): iOS pairs it in Settings and a footswitch press arrives in
 * the web view as an ordinary `keydown` for an arrow / Page Down / Space. Playwright's
 * `keyboard.press` produces exactly that — a real key event from outside the page, with no
 * synthetic `dispatchEvent` in sight — so a pedal and this probe are indistinguishable to the
 * reader. What cannot be proved here is the pairing itself, which is iOS's job, not the app's.
 *
 * Run under **webkit**: same engine as the iPad's WKWebView.
 *
 * Prints one line per press — the pages on screen before and after — and a PASS/FAIL summary.
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PORT = Number(process.argv[3] ?? 5207);
const PAGES = 12;
const SETTLE_MS = 900;

/**
 * Which pages are ON SCREEN, read off geometry rather than off React state.
 *
 * A wrapper counts as showing if most of its box is inside the viewport, which is true of both
 * leaves of a spread and of neither neighbour mid-scroll — so a sample taken after the turn has
 * settled is unambiguous, and one taken mid-glide reports the honest in-between.
 */
const onScreen = () => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return [...document.querySelectorAll("[data-page]")]
    .filter((w) => {
      const r = w.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const ox = Math.min(r.right, vw) - Math.max(r.left, 0);
      const oy = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      return ox > r.width * 0.6 && oy > r.height * 0.6;
    })
    .map((w) => Number(w.dataset.page))
    .sort((a, b) => a - b);
};

const run = async () => {
  const browser = await engine.launch();
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  };

  /** One pedal press, with the pages on screen either side of it. */
  const drive = async (page, key) => {
    const before = await page.evaluate(onScreen);
    await page.keyboard.press(key);
    await page.waitForTimeout(SETTLE_MS);
    const after = await page.evaluate(onScreen);
    return { before, after };
  };

  for (const [label, viewport, step] of [
    ["one page at a time (portrait)", { width: 414, height: 896 }, 1],
    ["a two-page spread (landscape)", { width: 1024, height: 768 }, 2],
  ]) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
      timeout: 120000,
    });
    await page.waitForTimeout(1500);

    const start = await page.evaluate(onScreen);
    console.log(`\n=== ${label} — opens on ${start.join(",")} ===`);
    check(
      `${label}: opens on ${step === 2 ? "a spread" : "one page"}`,
      start.length === step,
      `on screen: ${start.join(",") || "none"}`,
    );

    // Every key a common pedal mode sends, in both directions.
    for (const [key, dir] of [
      ["ArrowDown", 1],
      ["ArrowUp", -1],
      ["ArrowRight", 1],
      ["ArrowLeft", -1],
      ["PageDown", 1],
      ["PageUp", -1],
      [" ", 1],
      ["Backspace", -1],
    ]) {
      const { before, after } = await drive(page, key);
      const moved = (after[0] ?? 0) - (before[0] ?? 0);
      check(
        `${label}: ${key === " " ? "Space" : key} turns ${dir > 0 ? "forward" : "back"}`,
        moved === dir * step,
        `${before.join(",")} → ${after.join(",")} (want ${dir * step})`,
      );
    }

    // The ends of the piece: a foot left on the pedal must not keep scrolling.
    await page.keyboard.press("Home"); // not mapped — proves an unmapped key is ignored too
    const unmapped = await drive(page, "q");
    check(
      `${label}: an unmapped key does nothing`,
      unmapped.before.join() === unmapped.after.join(),
      `${unmapped.before.join(",")} → ${unmapped.after.join(",")}`,
    );

    for (let i = 0; i < PAGES; i += 1) await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(SETTLE_MS);
    const atStart = await page.evaluate(onScreen);
    check(`${label}: stops at the first page`, atStart[0] === 1, `on screen: ${atStart.join(",")}`);

    for (let i = 0; i < PAGES; i += 1) await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(SETTLE_MS);
    const atEnd = await page.evaluate(onScreen);
    check(
      `${label}: stops at the last page`,
      atEnd.includes(PAGES),
      `on screen: ${atEnd.join(",")} of ${PAGES}`,
    );

    check(`${label}: no page errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
};

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
