/**
 * Screenshot the Hatchery at each beat, so the cinematic can be judged without
 * playing the game.
 *
 *   node scripts/hatch-shots.mjs --rarity legendary --out /tmp/shots
 *   node scripts/hatch-shots.mjs --door --out /tmp/shots
 *
 * The beats are DERIVED from the same tier table the component animates from
 * (LOOK in HatcheryRun.tsx), so retiming a tier cannot silently land every
 * screenshot on the wrong phase — the table below must be kept equal to it, and
 * the mid-beat offsets are taken at the midpoint of each phase.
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
const banner = arg("banner", "crest");
const out = arg("out", "/tmp/hatch");
const door = process.argv.includes("--door");

/** Mirrors LOOK in src/skins/deep/HatcheryRun.tsx. */
const LOOK = {
  common: { descend: 500, charge: 700, commit: 640, hold: 0, open: 720, rise: 620 },
  rare: { descend: 500, charge: 700, commit: 720, hold: 250, open: 800, rise: 950 },
  epic: { descend: 500, charge: 700, commit: 820, hold: 600, open: 880, rise: 1250 },
  legendary: { descend: 500, charge: 700, commit: 900, hold: 1600, open: 950, rise: 1800 },
};

/** (name, ms-from-mount) at the midpoint of each phase that this tier has. */
function beatsFor(r) {
  const L = LOOK[r];
  const at = [];
  let t = 0;
  const phase = (name, len) => {
    if (len > 0) at.push([name, Math.round(t + len / 2)]);
    t += len;
  };
  phase("1-descend", L.descend);
  phase("2-charge", L.charge);
  phase("3-commit", L.commit);
  phase("4-hold", L.hold);
  phase("5-open", L.open);
  phase("6-rise", L.rise);
  at.push(["7-card", Math.round(t + 400)]);
  return at;
}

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
  const shots = door ? [["door", 500]] : beatsFor(rarity);
  const url = door
    ? `http://localhost:${PORT}/hatch-preview.html?door=1&banner=${banner}`
    : `http://localhost:${PORT}/hatch-preview.html?rarity=${rarity}&key=${key}&banner=${banner}`;

  for (const [name, at] of shots) {
    // one fresh page per beat: the reveal is a one-shot timeline, so the only
    // honest way to catch a beat is to mount it and wait exactly that long
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    page.on("pageerror", (e) => console.error("page error:", e.message));
    await page.goto(url);
    await page.waitForFunction(
      (ms) => {
        const t = window.__mountedAt;
        return typeof t === "number" && performance.now() - t >= ms;
      },
      at,
      { timeout: 30_000, polling: 16 },
    );
    await page.screenshot({ path: join(out, `${door ? banner : rarity}-${name}.png`) });
    await page.close();
    console.log(`${door ? banner : rarity}-${name}.png  @${at}ms`);
  }
} finally {
  await browser?.close();
  vite.kill();
}
