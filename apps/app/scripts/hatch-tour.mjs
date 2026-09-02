/**
 * Walk the REAL Hatchery end to end in a real browser and photograph every
 * screen: the door, the Rates and History sheets, a Path being named, a
 * single reveal's card, a ×5 run's grid, and the History with rows in it.
 * Console and page errors are collected and printed last.
 *
 *   node scripts/hatch-tour.mjs --out /tmp/tour [--w 390 --h 844]
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5198;
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const out = arg("out", "/tmp/tour");
const W = Number(arg("w", 390));
const H = Number(arg("h", 844));

function startVite() {
  const proc = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], { cwd: APP, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("vite did not start")), 60_000);
    proc.stdout.on("data", (b) => b.toString().includes("ready in") && (clearTimeout(t), resolve(proc)));
    proc.stderr.on("data", (b) => process.stderr.write(b));
    proc.on("exit", (c) => reject(new Error(`vite exited early (${c})`)));
  });
}

const vite = await startVite();
let browser;
try {
  browser = await chromium.launch({ channel: "chromium" });
  mkdirSync(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text()}`);
  });
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const say = (k, v) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);

  await page.goto(`http://localhost:${PORT}/hatch-preview.html?app=1&g=5000`);
  await page.waitForSelector(".hxb", { timeout: 20_000 });
  await page.waitForTimeout(700);
  say("PURSE", (await page.textContent(".hxb-purse")).replace(/\s+/g, " ").trim());
  say("RULE", (await page.textContent(".hxb-rule")).replace(/\s+/g, " ").trim());
  say("PLATE", (await page.textContent(".hxb-plate")).replace(/\s+/g, " ").trim());
  say("DOTS", await page.$$eval(".hxb-dots", (els) => els.map((e) => e.getAttribute("aria-label"))));
  say("DOOR_OVERFLOW", await page.evaluate(() => ({ scrollH: document.querySelector(".hx").scrollHeight, viewH: innerHeight })));
  await shot("1-door");

  await page.click(".hxb-icon[aria-label='Rates']");
  await page.waitForSelector(".hxs");
  await page.waitForTimeout(400);
  say("RATES_BARS", await page.$$eval(".hxs-bar", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim())));
  await shot("2-rates");
  await page.click(".hxs-close");

  await page.click(".hxb-icon[aria-label='History']");
  await page.waitForSelector(".hxs");
  await page.waitForTimeout(400);
  say("HISTORY_EMPTY", (await page.textContent(".hxs-body")).replace(/\s+/g, " ").trim().slice(0, 120));
  await shot("3-history-empty");
  await page.click(".hxs-close");

  // name a Path: the first Legendary on the strip that can be wished for
  const pathBtn = await page.$(".hxb-feat button:not([disabled])");
  if (pathBtn) {
    await pathBtn.click();
    await page.waitForTimeout(450);
    say("PATH_PLATE", (await page.textContent(".hxb-plate")).replace(/\s+/g, " ").trim());
    await shot("4-path");
  } else say("PATH", "no Legendary left to wish for");

  // one draw, through to its card
  await page.click(".hxb-draw:not(.is-ten)");
  await page.waitForSelector(".hx-reveal", { timeout: 5000 });
  await page.waitForTimeout(900);
  await shot("5-charge");
  await page.waitForSelector(".hx-card", { timeout: 12_000 });
  await page.waitForTimeout(700);
  say("CARD", (await page.textContent(".hx-card")).replace(/\s+/g, " ").trim());
  await shot("6-card");
  await page.click(".hx-card .hx-done:last-child");
  await page.waitForSelector(".hxb", { timeout: 5000 });
  await page.waitForTimeout(300);
  say("DOTS_AFTER_ONE", await page.$$eval(".hxb-dots", (els) => els.map((e) => e.getAttribute("aria-label"))));

  // a ×5, the aura, then straight to the grid
  await page.click(".hxb-draw.is-ten");
  // the opener is the 3D approach, with the CSS aura as its fallback
  await page.waitForSelector(".hx-approach, .hx-aura", { timeout: 5000 });
  await page.waitForTimeout(1400);
  await shot("7-approach");
  await page.waitForSelector(".hx-skipall", { timeout: 10_000 });
  await page.waitForTimeout(1200);
  await shot("8-reveal");
  await page.click(".hx-skipall");
  await page.waitForSelector(".hx-summary", { timeout: 5000 });
  await page.waitForTimeout(900);
  say("GRID", await page.$$eval(".hx-cell", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim())));
  say("CHIPS", await page.$$eval(".hx-summary-chips li", (els) => els.map((e) => e.textContent.trim())));
  say("ACTIONS", await page.$$eval(".hx-summary-actions button", (els) => els.map((e) => e.textContent.trim())));
  await shot("9-grid");
  await page.click(".hx-summary-actions button:last-child");
  await page.waitForSelector(".hxb", { timeout: 5000 });

  await page.click(".hxb-icon[aria-label='History']");
  await page.waitForSelector(".hxs-log", { timeout: 5000 });
  await page.waitForTimeout(400);
  say("HISTORY_ROWS", await page.$$eval(".hxs-row", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim())));
  say("COUNTERS", (await page.textContent(".hxs-counters")).replace(/\s+/g, " ").trim());
  await shot("10-history");

  say("ERRORS", errors.length ? errors : "none");
} finally {
  await browser?.close();
  vite.kill();
}
