#!/usr/bin/env node
// In-browser pitch-detector bench driver.
//
//   node apps/app/eval/pitch/run.mjs           # human-readable table
//   node apps/app/eval/pitch/run.mjs --json    # machine-readable
//
// Bundles bench.ts (the fixtures, floors and metrics live THERE) and runs it in
// a real browser: playwright's chromium when its browser cache is installed,
// else the system Chrome (channel "chrome" — what infra/runner/setup.sh
// guarantees on the CI runner). Exits 1 when an accuracy floor is broken;
// latency is informational only.
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const dir = path.dirname(fileURLToPath(import.meta.url));

const { outputFiles } = await build({
  entryPoints: [path.join(dir, "bench.ts")],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "PitchBench",
  platform: "browser",
  target: "es2022",
});
const js = outputFiles[0].text;

async function launch() {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ channel: "chrome" });
  }
}

const browser = await launch();
let out;
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: js });
  out = await page.evaluate(() => PitchBench.run());
} finally {
  await browser.close();
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const pct = (x) => `${(100 * x).toFixed(1)}%`;
  console.log(`pitch bench — ${out.userAgent}\n`);
  console.log("fixture                        frames  RPA50   med|¢|  octave  unvoiced  µs/hop");
  for (const r of out.results) {
    console.log(
      [
        r.name.padEnd(30),
        String(r.frames).padStart(6),
        pct(r.rpa50).padStart(7),
        (r.medianAbsCents == null ? "—" : r.medianAbsCents.toFixed(1)).padStart(7),
        pct(r.octaveRate).padStart(7),
        pct(r.unvoicedRate).padStart(9),
        r.usPerHop.toFixed(0).padStart(7),
      ].join(" "),
    );
  }
}

if (out.failures.length) {
  console.error(`\nFAIL — ${out.failures.length} accuracy floor(s) broken:`);
  for (const f of out.failures) console.error(`  ${f}`);
  process.exitCode = 1;
} else {
  console.error("\nPASS — all accuracy floors hold.");
}
