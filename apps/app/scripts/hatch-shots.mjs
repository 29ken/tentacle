/**
 * Screenshot the Hatchery reveal at each beat, so the animation can be judged
 * without playing the game. Writes PNGs to the path given by --out.
 *
 *   node scripts/hatch-shots.mjs --rarity legendary --out /tmp/shots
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
const rarity = arg("rarity", "legendary");
const key = arg("key", "crown");
const out = arg("out", "/tmp/hatch");

/** The beats, in ms from mount — see CHARGE_MS / COMMIT_MS / BURST_MS. */
const BEATS = [
  ["1-charge", 700],
  ["2-commit", 1350],
  ["3-burst", 1900],
  ["4-card", 2900],
];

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
  for (const [name, at] of BEATS) {
    // one fresh page per beat: the reveal is a one-shot timeline, so the only
    // honest way to catch a beat is to mount it and wait exactly that long
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await page.goto(`http://localhost:${PORT}/hatch-preview.html?rarity=${rarity}&key=${key}`);
    // time the beat from React mounting, not from the page settling
    await page.waitForFunction(
      (ms) => {
        const t = window.__mountedAt;
        return typeof t === "number" && performance.now() - t >= ms;
      },
      at,
      { timeout: 30_000, polling: 16 },
    );
    await page.screenshot({ path: join(out, `${rarity}-${name}.png`) });
    await page.close();
    console.log(`${rarity}-${name}.png`);
  }
} finally {
  await browser?.close();
  vite.kill();
}
