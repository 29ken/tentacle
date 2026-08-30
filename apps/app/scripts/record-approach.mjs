/**
 * Record real video of the ×5 approach — the first time this reveal has
 * actually been WATCHED rather than judged from spaced screenshots, which
 * cannot show interpolation quality, hitches in the curve shape, or whether
 * several motion sources are visibly fighting each other.
 *
 *   node scripts/record-approach.mjs --out /tmp/rec
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5202;
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const out = arg("out", "/tmp/rec");
const which = arg("which", "approach");

function startVite() {
  const proc = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], { cwd: APP, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("vite did not start")), 60_000);
    proc.stdout.on("data", (b) => b.toString().includes("ready in") && (clearTimeout(t), resolve(proc)));
    proc.on("exit", (c) => reject(new Error(`vite exited early (${c})`)));
  });
}

const vite = await startVite();
let browser;
try {
  browser = await chromium.launch({ channel: "chromium" });
  mkdirSync(out, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    recordVideo: { dir: out, size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();

  await page.goto(`http://localhost:${PORT}/hatch-preview.html?app=1&g=5000`);
  if (which === "approach") {
    await page.waitForSelector(".hxb-draw.is-ten", { timeout: 20_000 });
    await page.waitForTimeout(500);
    await page.click(".hxb-draw.is-ten");
    await page.waitForTimeout(6300);
  } else {
    await page.waitForSelector(".hxb-draw:not(.is-ten)", { timeout: 20_000 });
    await page.waitForTimeout(500);
    await page.click(".hxb-draw:not(.is-ten)");
    await page.waitForTimeout(10_000);
  }

  await page.close();
  const video = page.video();
  const path = await video.path();
  console.log("VIDEO:", path);
} finally {
  await browser?.close();
  vite.kill();
}
