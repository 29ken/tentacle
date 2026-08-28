/**
 * DEV PROBE — does "Reset face" appearing shove the rest of the sheet down?
 *
 *   npx vite --port 5231 --strictPort         # from apps/app
 *   node src/dev/probeResetShift.mjs [chromium|webkit] [outDir]
 *
 * WHY IT EXISTS: the reset button used to be added to and removed from the stage, so the
 * first change you made to Inky's face grew the stage by a row and pushed the category rail
 * and the whole grid of options down the screen (Ken, 2026-08-28). It now holds its row while
 * invisible. Only a browser can settle that, so this measures the rail's top with the button
 * idle and again with it showing, and fails on any movement.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const OUT = process.argv[3] ?? "/tmp/inky-reset-shift";
const BASE = "http://localhost:5231/inky-fit-harness.html?sheet=1";

mkdirSync(OUT, { recursive: true });
const browser = await engine.launch();
const fail = [];

const page = await browser.newPage({ viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 });
page.on("pageerror", (e) => fail.push(`page error: ${e.message}`));
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForSelector(".ink-cat-rail");
await page.waitForTimeout(500);

const tops = () =>
  page.evaluate(() => {
    const at = (sel) => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().top) : null;
    };
    return { rail: at(".ink-cat-rail"), panel: at(".ink-cust-section"), hint: at(".den-hint") };
  });

const idle = await tops();
await page.locator(".ink-cust-stage").screenshot({ path: `${OUT}/reset-idle.png`, animations: "disabled" });

// force the button on exactly as a first change to his face would
await page.evaluate(() => document.querySelector(".ink-cust-reset")?.classList.remove("is-idle"));
await page.waitForTimeout(200);
const shown = await tops();
const shownVisibility = await page.evaluate(
  () => getComputedStyle(document.querySelector(".ink-cust-reset")).visibility,
);
await page.locator(".ink-cust-stage").screenshot({ path: `${OUT}/reset-shown.png`, animations: "disabled" });

for (const k of ["rail", "panel", "hint"]) {
  if (idle[k] == null) fail.push(`${k}: not on the page`);
  else if (idle[k] !== shown[k]) fail.push(`${k} moved ${shown[k] - idle[k]}px when Reset face appeared`);
}
// control: the measurement has to be able to see a shift at all, so take the button out of the
// layout the way the old conditional render did and check the rail really does move.
await page.evaluate(() => document.querySelector(".ink-cust-reset")?.remove());
await page.waitForTimeout(200);
const gone = await tops();
if (gone.rail === idle.rail) fail.push("control: the rail did not move even with the button removed — probe is blind");

if (shownVisibility !== "visible") fail.push(`Reset face did not become visible (${shownVisibility})`);

console.log("idle ", JSON.stringify(idle));
console.log("shown", JSON.stringify(shown));
console.log("gone ", JSON.stringify(gone), "(control — this one is meant to move)");
await browser.close();
if (fail.length) {
  console.error("FAIL\n" + fail.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
console.log(`PASS — the rail, the grid and the footnote all stay put; shots in ${OUT}`);
