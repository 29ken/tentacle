/**
 * Measure ACTUAL frame timing during the reveal, not inferred from
 * screenshots. Records every requestAnimationFrame delta for the whole
 * cinematic and reports mean fps, worst stutters, and how many frames missed
 * the 60fps budget — the one diagnostic that tells jank (a real performance
 * problem) apart from curve shape (a design problem), which look identical
 * in a screenshot.
 *
 *   node scripts/frame-timing.mjs --which approach|gate --out /tmp/timing
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5201;
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const which = arg("which", "approach");
const out = arg("out", "/tmp/timing");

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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });

  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
  });

  await page.goto(`http://localhost:${PORT}/hatch-preview.html?app=1&g=5000`);
  // re-arm the recorder after navigation, since goto() is a fresh document
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
  });

  if (which === "approach") {
    await page.waitForSelector(".hxb-draw.is-ten", { timeout: 20_000 });
    await page.waitForTimeout(600);
    await page.click(".hxb-draw.is-ten");
    await page.waitForTimeout(6200);
  } else {
    await page.waitForSelector(".hxb-draw:not(.is-ten)", { timeout: 20_000 });
    await page.waitForTimeout(600);
    await page.click(".hxb-draw:not(.is-ten)");
    await page.waitForTimeout(10_000);
  }

  const frames = await page.evaluate(() => window.__frames);
  const n = frames.length;
  const sorted = [...frames].sort((a, b) => a - b);
  const mean = frames.reduce((a, b) => a + b, 0) / n;
  const p50 = sorted[Math.floor(n * 0.5)];
  const p95 = sorted[Math.floor(n * 0.95)];
  const p99 = sorted[Math.floor(n * 0.99)];
  const max = sorted[n - 1];
  const over33 = frames.filter((f) => f > 33).length; // missed 60fps budget outright
  const over50 = frames.filter((f) => f > 50).length; // a felt stutter
  const over100 = frames.filter((f) => f > 100).length; // a real hitch

  const report = {
    which,
    frameCount: n,
    fps: Math.round(1000 / mean),
    meanMs: +mean.toFixed(2),
    p50Ms: +p50.toFixed(2),
    p95Ms: +p95.toFixed(2),
    p99Ms: +p99.toFixed(2),
    maxMs: +max.toFixed(2),
    framesOver33ms: over33,
    framesOver50ms: over50,
    framesOver100ms: over100,
    worst10: sorted.slice(-10).map((x) => +x.toFixed(1)),
  };
  writeFileSync(join(out, `${which}-timing.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  vite.kill();
}
