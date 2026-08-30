/**
 * Photograph the ×5 opener across its own timeline — the forward pass, the
 * camera swinging to profile, and the colour taking the frame.
 *
 *   node scripts/approach-shots.mjs --out /tmp/approach
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5199;
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const out = arg("out", "/tmp/approach");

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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`PAGEERROR: ${e.message}`));

  await page.goto(`http://localhost:${PORT}/hatch-preview.html?app=1&g=5000`);
  await page.waitForSelector(".hxb-draw.is-ten", { timeout: 20_000 });
  await page.waitForTimeout(700); // let the engines warm
  await page.click(".hxb-draw.is-ten");
  await page.waitForSelector(".hx-approach", { timeout: 5000 });

  // Sampled against an ABSOLUTE clock started at the click. Waiting for
  // deltas between shots silently accumulates the cost of every screenshot —
  // ~200ms each at DPR 2 — so the last frames landed after the opener had
  // already handed over, and the filenames lied about when they were taken.
  const t0 = Date.now();
  for (const at of [500, 1200, 2000, 2800, 3500, 4200, 4700, 5100, 5350, 5450, 5550, 5700, 5900]) {
    const wait = at - (Date.now() - t0);
    if (wait > 0) await page.waitForTimeout(wait);
    const real = Date.now() - t0;
    await page.screenshot({ path: join(out, `approach-${String(at).padStart(4, "0")}.png`) });
    console.log(`approach-${at}.png  (taken at ${real}ms)`);
  }
  console.log("ERRORS:", errors.length ? errors : "none");
} finally {
  await browser?.close();
  vite.kill();
}
