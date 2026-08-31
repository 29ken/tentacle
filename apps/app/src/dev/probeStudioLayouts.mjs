/**
 * Shoot the studio's four layouts off the bench (studio-harness.html).
 *
 * Screenshots each shape at phone width in both themes, and — because a
 * screenshot flatters a layout that is quietly overflowing — asserts in-page
 * that nothing inside a frame is wider than the frame. `scrollWidth >
 * clientWidth` misses a sub-pixel ellipsis, but it catches the gross breakage
 * this probe exists for: a tile row, a chart, or a dock that doesn't fit 390px.
 *
 *   node src/dev/probeStudioLayouts.mjs            # assumes vite on :5241
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.env.PROBE_BASE ?? "http://localhost:5241";
const OUT = process.env.PROBE_OUT ?? "/tmp/studio-layouts";
const LAYOUTS = ["classic", "focus", "dashboard", "journal"];

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const problems = [];

for (const theme of ["light", "dark"]) {
  for (const only of LAYOUTS) {
    const page = await browser.newPage({
      viewport: { width: 460, height: 900 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
    });
    await page.goto(`${BASE}/studio-harness.html?only=${only}&theme=${theme}`, {
      waitUntil: "networkidle",
    });
    await page.waitForSelector(`[data-frame="${only}"]`);
    await page.waitForTimeout(400);

    // Anything sticking out of the phone frame, and anything with clipped text.
    const overflow = await page.evaluate((name) => {
      const frame = document.querySelector(`[data-frame="${name}"]`);
      const out = [];
      if (!frame) return [{ sel: "frame", note: "missing" }];
      const fw = frame.clientWidth;
      for (const el of frame.querySelectorAll("*")) {
        if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
          const style = getComputedStyle(el);
          // A pane that is MEANT to scroll sideways (the dock) is not a bug.
          if (style.overflowX === "auto" || style.overflowX === "scroll") continue;
          out.push({
            sel: el.className || el.tagName,
            scroll: el.scrollWidth,
            client: el.clientWidth,
          });
        }
        const r = el.getBoundingClientRect();
        const fr = frame.getBoundingClientRect();
        if (r.width > 0 && (r.right > fr.right + 1 || r.left < fr.left - 1)) {
          out.push({ sel: `${el.className || el.tagName} (outside frame, ${fw}px)` });
        }
      }
      return out;
    }, only);

    if (overflow.length) problems.push({ theme, only, overflow: overflow.slice(0, 6) });

    const frame = page.locator(`[data-frame="${only}"]`);
    await frame.screenshot({
      path: `${OUT}/${only}-${theme}.png`,
      animations: "disabled",
      timeout: 90000,
    });
    console.log(`shot ${only} ${theme}${overflow.length ? ` (${overflow.length} overflow)` : ""}`);
    await page.close();
  }
}

// Focus keeps the whole tool shelf behind one button, so that button opening
// is the layout's single point of failure — shoot it actually open.
{
  const page = await browser.newPage({
    viewport: { width: 460, height: 900 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  await page.goto(`${BASE}/studio-harness.html?only=focus`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForSelector(".focus-sheet");
  const tools = await page.locator(".focus-sheet .studio-tool").count();
  if (tools < 4) problems.push({ only: "focus", overflow: [{ sel: `sheet has ${tools} tools` }] });
  await page.screenshot({
    path: `${OUT}/focus-sheet.png`,
    animations: "disabled",
    timeout: 90000,
  });
  console.log(`focus sheet opens with ${tools} tools`);
  // And it closes again — a sheet you can't dismiss traps the room.
  await page.getByRole("button", { name: "Done" }).click();
  await page.waitForSelector(".focus-sheet", { state: "detached" });
  console.log("focus sheet closes");
  await page.close();
}

// All four side by side, so the shapes can be compared in one look.
const page = await browser.newPage({
  viewport: { width: 1720, height: 900 },
  deviceScaleFactor: 2,
  reducedMotion: "reduce",
});
await page.goto(`${BASE}/studio-harness.html`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/all-light.png`, animations: "disabled", timeout: 90000 });
await page.goto(`${BASE}/studio-harness.html?theme=dark`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/all-dark.png`, animations: "disabled", timeout: 90000 });
await page.close();

await browser.close();

if (problems.length) {
  console.log("\nOVERFLOW:");
  console.log(JSON.stringify(problems, null, 2));
} else {
  console.log("\nno overflow in any layout, either theme");
}
console.log(`PNGs in ${OUT}`);
