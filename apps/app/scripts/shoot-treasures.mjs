/**
 * Re-shoot the den's hoard from its own meshes.
 *
 *   node scripts/shoot-treasures.mjs [--long 1024] [--quality 0.9] [--only h1,s200]
 *
 * The shipped stills were 93-150px and got drawn at up to 780 device px in the
 * lift overlay and the ceremony — a 5-6x upscale, which is the whole reason the
 * hoard read as mush. three/treasureMesh.ts already carries real geometry and
 * materials for every honor, so this renders each one at 1024px on its long
 * edge and overwrites the webp in place. Nothing else has to change: the
 * artId -> file mapping in treasureImg.ts and every CSS box stay as they are.
 *
 * Re-run after editing a mesh. It is a tool, not part of the build.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, "..");
const OUT = join(APP, "src/skins/deep/img");
const PORT = 5199;

/** artId -> basename, mirroring TREASURE_IMG in src/skins/deep/treasureImg.ts. */
const SHOTS = {
  h1: "ty-pearl-0",
  h5: "ty-pearl-1",
  h10: "ty-pearl-2",
  h25: "ty-pearl-3",
  h50: "ty-pearl-4",
  h100: "ty-shell-0",
  h250: "ty-shell-1",
  h500: "ty-shell-2",
  h1000: "ty-shell-3",
  s3: "ty-light-0",
  s7: "ty-light-1",
  s14: "ty-light-2",
  s30: "ty-strand",
  s60: "ty-light-3",
  s100: "ty-light-4",
  s200: "ty-beacon",
  "aw-cowrie": "ty-shell-4",
  "aw-engraved": "ty-engraved",
  "aw-vertebra": "ty-relic-0",
  "aw-skull": "ty-relic-1",
  "aw-shard": "ty-relic-2",
  "aw-amphora": "ty-relic-3",
  "aw-bell": "ty-relic-4",
  "aw-pebble": "ty-pebble",
};

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const long = Number(arg("long", 1024));
const quality = Number(arg("quality", 0.9));
const only = arg("only", "");
const wanted = only ? only.split(",").map((s) => s.trim()) : Object.keys(SHOTS);

/** Start vite in dev so the page can import the TS mesh modules directly. */
function startVite() {
  const proc = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: APP,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const done = setTimeout(() => reject(new Error("vite did not start in 60s")), 60_000);
    proc.stdout.on("data", (b) => {
      if (b.toString().includes("ready in")) {
        clearTimeout(done);
        resolve(proc);
      }
    });
    proc.stderr.on("data", (b) => process.stderr.write(b));
    proc.on("exit", (c) => reject(new Error(`vite exited early (${c})`)));
  });
}

const vite = await startVite();
let browser;

try {
  browser = await chromium.launch({
    // The full browser, not the headless shell: the shell ships no WebGL, and
    // it is also the binary `playwright install chromium` may have skipped.
    channel: "chromium",
    // No GPU in here; SwiftShader is what actually rasterises these.
    args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1280 } });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(`http://localhost:${PORT}/shoot-treasures.html`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => typeof window.shoot === "function", null, { timeout: 30_000 });

  mkdirSync(OUT, { recursive: true });
  let total = 0;
  for (const artId of wanted) {
    const base = SHOTS[artId];
    if (!base) throw new Error(`unknown artId: ${artId}`);
    const shot = await page.evaluate((spec) => window.shoot(spec), { artId, long, quality });
    const bytes = Buffer.from(shot.url.split(",")[1], "base64");
    writeFileSync(join(OUT, `${base}.webp`), bytes);
    total += bytes.length;
    console.log(`${base}.webp  ${shot.w}x${shot.h}  ${(bytes.length / 1024).toFixed(1)}KB`);
  }
  console.log(`\n${wanted.length} pieces, ${(total / 1024).toFixed(0)}KB total`);
} finally {
  // vite is a child process: leaving it up holds the port and poisons the next run
  await browser?.close();
  vite.kill();
}
