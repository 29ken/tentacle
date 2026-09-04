/**
 * DEV PROBE — does a BUILT face actually land on Inky?
 *
 *   npx vite --port 5207 --strictPort         # from apps/app
 *   node src/dev/probeInkyFit.mjs [chromium|webkit] [outDir]
 *
 * WHY IT EXISTS: the anchors in skins/deep/parts.ts are measured off his renders, and
 * parts.test.ts pins those numbers — but a unit test asserts arithmetic, not pixels. Every
 * part is placed by CSS percentages on a square canvas, so only a browser settles whether an
 * eye lands on the eye. That gap is exactly how the 2026-08-24 bug survived: the anchors
 * drifted off the re-derived master, every test still passed, and customising him put a
 * 17%-oversized face on him.
 *
 * What this catches that vitest cannot: a part drawn outside his silhouette, a hat perched
 * off the dome, and the size dial failing to move anything. It shoots one PNG per category —
 * they are for a human to look at — and asserts the two things a machine can judge: the parts
 * sit inside his body, and dragging the dial really does resize the part.
 */
import { chromium, webkit } from "playwright";
import { mkdirSync } from "node:fs";

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const OUT = process.argv[3] ?? "/tmp/inky-fit";
const BASE = "http://localhost:5207/inky-fit-harness.html";
const ROWS = ["eyes", "mouths", "cheeks", "hats", "extras", "sizes", "eye sizes"];

mkdirSync(OUT, { recursive: true });
const browser = await engine.launch();
const fail = [];

const bench = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 });
bench.on("pageerror", (e) => fail.push(`page error: ${e.message}`));
await bench.goto(BASE, { waitUntil: "networkidle" });
await bench.waitForSelector('[data-row="extras"]');
await bench.waitForTimeout(800);

for (const row of ROWS) {
  await bench
    .locator(`[data-row="${row}"]`)
    .screenshot({ path: `${OUT}/${row.replace(/\s/g, "-")}.png`, animations: "disabled" });
}

// Every part must sit on him, not beside him. His body fills the middle ~90% of its own
// square canvas, and a hat is allowed to stand proud of the top — nothing else is.
const stray = await bench.evaluate(() => {
  const out = [];
  for (const fig of document.querySelectorAll(".inky-img")) {
    const box = fig.getBoundingClientRect();
    for (const part of fig.querySelectorAll(".inky-part")) {
      const p = part.getBoundingClientRect();
      const name = part.getAttribute("src")?.split("/").pop() ?? "?";
      // worn-view hats carry ink that hangs below the brow (a pom, the jelly
      // crown's tentacles), so "hat" reaches to just above his mouth line
      const isHat = p.bottom < box.top + box.height * 0.62;
      if (p.left < box.left - box.width * 0.12 || p.right > box.right + box.width * 0.12)
        out.push(`${name}: runs off the side`);
      if (!isHat && (p.top < box.top || p.bottom > box.bottom)) out.push(`${name}: runs off the top/bottom`);
    }
  }
  return out;
});
fail.push(...stray);

// …and the dial has to move something. Drag it and read the part back off the DOM.
const sheet = await browser.newPage({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2 });
sheet.on("pageerror", (e) => fail.push(`sheet error: ${e.message}`));
await sheet.goto(`${BASE}?sheet=1`, { waitUntil: "networkidle" });
await sheet.waitForSelector(".ink-size-range");
await sheet.waitForTimeout(600);
await sheet.screenshot({ path: `${OUT}/sheet.png`, animations: "disabled" });

/** The eye as a fraction of his canvas — the same units parts.ts is written in, so this is
 *  directly comparable to ANCHORS.eyeW rather than to a pixel count that depends on layout. */
const eyeFrac = () =>
  sheet.evaluate(() => {
    const stage = document.querySelector(".ink-cust-preview");
    const el = stage?.querySelector('img[src*="pt-eye"]');
    if (!stage || !el) return 0; // untouched: he is his own photograph, with no parts at all
    return el.getBoundingClientRect().width / stage.getBoundingClientRect().width;
  });

// Untouched he must be the PHOTOGRAPH — a rebuild of a face we have not been asked to
// change is a worse picture than the one he was shot with.
if ((await eyeFrac()) !== 0) fail.push("an untouched Inky was rebuilt instead of photographed");

const rail = await sheet.locator(".ink-size-range").boundingBox();
await sheet.mouse.move(rail.x + rail.width * 0.5, rail.y + rail.height / 2);
await sheet.mouse.down();
await sheet.mouse.move(rail.x + rail.width * 0.92, rail.y + rail.height / 2, { steps: 12 });
await sheet.mouse.up();
await sheet.waitForTimeout(400);
const after = await eyeFrac();
const readout = await sheet.locator(".ink-size-val").innerText();
await sheet.screenshot({ path: `${OUT}/sheet-dragged.png`, animations: "disabled" });

// Drag somewhere else and compare the two, rather than checking either against a constant
// typed in here. The eyes carry their own measured width (his own are cut from the render,
// the drawn expressions are not), and a second copy of that number in this file is one more
// thing to drift — which is the very bug this probe exists to catch. Two points on the dial
// pin the thing that actually matters: the drawn eye tracks the read-out proportionally.
await sheet.mouse.move(rail.x + rail.width * 0.92, rail.y + rail.height / 2);
await sheet.mouse.down();
await sheet.mouse.move(rail.x + rail.width * 0.08, rail.y + rail.height / 2, { steps: 12 });
await sheet.mouse.up();
await sheet.waitForTimeout(400);
const small = await eyeFrac();
const smallRead = await sheet.locator(".ink-size-val").innerText();

const unit = (w, r) => w / (parseInt(r, 10) / 100); // the eye at 100%, implied by this point
const [u1, u2] = [unit(after, readout), unit(small, smallRead)];
if (!(Math.abs(u1 - u2) < 0.006))
  fail.push(`the eye does not track the dial: ${readout} implies a ${u1.toFixed(4)} eye, ${smallRead} implies ${u2.toFixed(4)}`);
if (readout === "100%" || smallRead === "100%") fail.push("dragged the dial and the read-out never moved");
if (!(small < after)) fail.push(`dragged the dial down and the eye did not shrink (${after} -> ${small})`);

await browser.close();
console.log(`eye ${after.toFixed(4)} at ${readout}, ${small.toFixed(4)} at ${smallRead} — both imply a ~${u1.toFixed(4)} eye at 100%`);
console.log(fail.length ? `FAIL\n  ${fail.join("\n  ")}` : `OK — shots in ${OUT}`);
process.exit(fail.length ? 1 : 0);
