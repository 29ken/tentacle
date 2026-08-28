/**
 * DEV PROBE — is a REBUILT default face still his own face?
 *
 *   npx vite --port 5211 --strictPort          # from apps/app
 *   node src/dev/probeInkyOwnFace.mjs [chromium|webkit] [outDir]
 *
 * WHY IT EXISTS (Ken, 2026-08-28): changing any one cosmetic used to visibly
 * change ALL of them — cheeks, eyes and mouth together — and dragging the size
 * dial up from small snapped the eyes as it passed 100%. Both are the same
 * thing: `looksFor` answers an untouched look with his PHOTOGRAPH and anything
 * else with a rebuild, and the rebuild used separately drawn sprites, so the
 * flip between the two was a visible jump.
 *
 * His own `round` / `smile` / `gold` are now cut out of the render itself, so
 * the two are the same picture and the flip is invisible. This asserts that in
 * a real browser: the parts are placed by CSS percentages and resized by the
 * compositor, which is the only judge of where they actually land. A unit test
 * asserts the arithmetic and would pass either way — that is exactly how the
 * 2026-08-24 anchor drift survived.
 *
 * The diff runs in the page, on canvases drawn from the two rendered cells, so
 * there is no image library to install.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const OUT = process.argv[3] ?? "/tmp/inky-own-face";
const BASE = "http://localhost:5211/inky-fit-harness.html";
mkdirSync(OUT, { recursive: true });

const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 2 });
const fail = [];
page.on("pageerror", (e) => fail.push(`page error: ${e.message}`));
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForSelector('[data-row="his own face"] .inky-img img');
await page.waitForTimeout(600);

const cells = page.locator('[data-row="his own face"] .inky-img');
await cells.nth(0).screenshot({ path: `${OUT}/photograph.png`, animations: "disabled" });
await cells.nth(1).screenshot({ path: `${OUT}/rebuilt.png`, animations: "disabled" });

/**
 * Redraw both cells into one canvas each and compare. Every layer is an <img>
 * with a known src and a known CSS box, so the page can replay them onto a
 * canvas at the same scale and read the pixels back.
 */
const r = await page.evaluate(async () => {
  const cells = [...document.querySelectorAll('[data-row="his own face"] .inky-img')];
  const shot = async (cell) => {
    const box = cell.getBoundingClientRect();
    const W = Math.round(box.width);
    const H = Math.round(box.height);
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    for (const img of cell.querySelectorAll("img")) {
      await img.decode().catch(() => {});
      const b = img.getBoundingClientRect();
      ctx.drawImage(img, b.left - box.left, b.top - box.top, b.width, b.height);
    }
    return ctx.getImageData(0, 0, W, H).data;
  };
  const a = await shot(cells[0]);
  const b = await shot(cells[1]);
  if (a.length !== b.length) return { mismatch: true };
  let worst = 0;
  let over = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    // compare over the same ground: unmatched alpha shows up as colour here
    const d =
      Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]);
    sum += d;
    if (d > worst) worst = d;
    if (d > 80) over++;
  }
  const px = a.length / 4;
  return { px, worst, over, mean: sum / px };
});

if (r.mismatch) fail.push("the two cells are not the same size");
else {
  const pct = (100 * r.over) / r.px;
  console.log(
    `photograph vs rebuilt: ${r.px} px, mean ${r.mean.toFixed(2)}/1020, worst ${r.worst}, ${r.over} px (${pct.toFixed(3)}%) over 80`,
  );
  // A rebuild that IS his own face differs only in encoder grain and the odd
  // rim pixel. More than that means a feature landed where the paint is not.
  if (r.mean > 12) fail.push(`rebuilt face differs from the photograph by a mean of ${r.mean.toFixed(1)}/1020`);
  if (pct > 1) fail.push(`rebuilt face differs on ${pct.toFixed(2)}% of pixels`);
}

await browser.close();
if (fail.length) {
  console.error("FAIL\n" + fail.map((f) => ` - ${f}`).join("\n"));
  process.exit(1);
}
console.log(`PASS — shots in ${OUT}/`);
