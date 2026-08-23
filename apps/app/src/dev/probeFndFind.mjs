/**
 * Screenshot the FundamentalsBuilder find screen through the dev harness.
 * Usage: node src/dev/probeFndFind.mjs [outDir]
 */
import { chromium } from "playwright";

const OUT = process.argv[2] ?? "/Users/kenk/.claude/jobs/52dca8f7/tmp";
const BASE = "http://localhost:5233/fnd-harness.html";

const browser = await chromium.launch();

async function shoot(name, { dark = false, width = 390, drive } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  // The student-model fetch may hang against nothing — fail it fast.
  await page.route("**/v1/**", (r) => r.abort());
  page.on("pageerror", (e) => console.log(`[${name}] pageerror:`, e.message));
  await page.goto(BASE + (dark ? "?dark=1" : ""));
  await page.waitForSelector(".fnd-list, .fnd-build", { timeout: 15000 });
  if (drive) await drive(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false, animations: "disabled" });
  // In-page sanity: nothing should overflow the viewport sideways.
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  const counts = await page.evaluate(() => ({
    chips: document.querySelectorAll(".fnd-groups .chip").length,
    recos: document.querySelectorAll(".fnd-reco").length,
    rows: document.querySelectorAll(".fnd-row").length,
    build: document.querySelectorAll(".fnd-build").length,
  }));
  console.log(name, JSON.stringify(counts), overflow ? "H-OVERFLOW!" : "no h-overflow");
  await ctx.close();
}

await shoot("fnd-find-light");
await shoot("fnd-find-dark", { dark: true });
await shoot("fnd-find-narrow", { width: 320 });
await shoot("fnd-find-search", {
  drive: async (page) => {
    await page.fill('input[type="search"]', "g harm");
  },
});
await shoot("fnd-find-chip", {
  drive: async (page) => {
    await page.locator(".fnd-groups .chip", { hasText: "Arpeggios" }).click();
  },
});
await shoot("fnd-find-empty", {
  drive: async (page) => {
    await page.fill('input[type="search"]', "zzzz");
  },
});

await browser.close();
