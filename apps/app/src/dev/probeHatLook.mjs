/**
 * DEV PROBE — one hat, large, from the REAL render path, for looking at.
 *
 *   npx vite --port 5207 --strictPort         # from apps/app
 *   node src/dev/probeHatLook.mjs <outDir> bandana,santa,...   [--guides]
 *
 * WHY IT EXISTS: fit is judged by eye, and the eye needs the shipping pixels at
 * device scale — not a thumbnail row and not a Python compositor that merely
 * agrees with the CSS most of the time. This mounts the fit harness, grows every
 * Inky to 480px, and screenshots each named hat's `.inky-img` box on its own.
 * With --guides it draws the face axis (green), his eye centres and brow line
 * (orange) and the crown top (blue) over each shot, so "centred" and "seated"
 * are read off the picture rather than believed.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const args = process.argv.slice(2);
const guides = args.includes("--guides");
const [outDir, idList] = args.filter((a) => !a.startsWith("--"));
const ids = idList.split(",");
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
await page.goto("http://localhost:5207/inky-fit-harness.html", { waitUntil: "networkidle" });
await page.addStyleTag({
  content: 'html[data-skin="deep"] .fit-inky{height:480px !important} *{animation:none !important}',
});
if (guides) {
  // the guides are % of the square box, exactly as parts are placed
  await page.addStyleTag({
    content: `
      .inky-img::before, .inky-img::after { content: ""; position: absolute; pointer-events: none; z-index: 9; }
      .inky-img::before { left: 49.9%; top: 0; width: 2px; height: 100%; background: rgba(0,255,140,.9); }
      .inky-img::after  { left: 0; top: 34.4%; width: 100%; height: 2px; background: rgba(255,170,0,.9); }
      .inky-img .eye-guide { position: absolute; top: 28%; height: 28%; width: 2px; background: rgba(255,170,0,.9); z-index: 9; pointer-events: none; }
      .inky-img .crown-guide { position: absolute; left: 0; top: 14%; width: 100%; height: 1px; background: rgba(120,200,255,.9); z-index: 9; pointer-events: none; }`,
  });
  await page.evaluate(() => {
    for (const box of document.querySelectorAll('[data-row="hats"] .inky-img')) {
      for (const x of [49.9 - 13.57, 49.9 + 13.57]) {
        const g = document.createElement("i");
        g.className = "eye-guide";
        g.style.left = `${x}%`;
        box.appendChild(g);
      }
      const c = document.createElement("i");
      c.className = "crown-guide";
      box.appendChild(c);
    }
  });
}
await page.waitForTimeout(800);
for (const id of ids) {
  const fig = page.locator('[data-row="hats"] figure').filter({ has: page.locator(`figcaption:text-is("${id}")`) });
  const img = fig.locator(".inky-img").first();
  await img.scrollIntoViewIfNeeded();
  await img.screenshot({ path: `${outDir}/${id}.png` });
  console.log("shot", id);
}
await browser.close();
