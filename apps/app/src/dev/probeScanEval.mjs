/**
 * DEV PROBE — drive the scan eval harness over every photo in eval/scan/photos/
 * and write the verdicts where a human can look at them.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeScanEval.mjs [webkit|chromium] [port]
 *
 * Outputs, per photo, a side-by-side panel PNG (photo+detected quad | plain warp |
 * document finish | color finish) into eval/scan/out/, plus report.json with the
 * detection result, timings, and the sharpness scores of the original and its
 * re-blurred variants — the numbers BLURRY_BELOW in sharpness.ts is calibrated
 * against. See eval/scan/README.md for how to source photos.
 *
 * webkit by default: it is the engine inside the iPhone/iPad's WKWebView, so its
 * canvas decode/resample path is the one the shipping scanner actually runs on.
 */
import { readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PORT = Number(process.argv[3] ?? 5199);

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const photosDir = join(appDir, "eval", "scan", "photos");
const outDir = join(appDir, "eval", "scan", "out");
mkdirSync(outDir, { recursive: true });

const photos = readdirSync(photosDir)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();
if (photos.length === 0) {
  console.error(`no photos in ${photosDir} — see eval/scan/README.md`);
  process.exit(1);
}
console.log(`${photos.length} photos: ${photos.join(", ")}`);

const browser = await engine.launch();
const page = await browser.newPage();
page.on("console", (m) => {
  if (m.type() === "error") console.error("[page]", m.text());
});
await page.goto(`http://localhost:${PORT}/scan-harness.html`, { waitUntil: "load" });

const urls = photos.map((name) => ({ name, url: `/eval/scan/photos/${name}` }));
const result = await page.evaluate(
  (list) => window.__scanEval(list),
  urls,
  // Big photos through a full pipeline; give it room.
);

for (const { name, dataUrl } of result.images) {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const file = join(outDir, name.replace(/\.[^.]+$/, "") + ".panel.png");
  writeFileSync(file, Buffer.from(b64, "base64"));
  console.log("wrote", file);
}
writeFileSync(join(outDir, "report.json"), JSON.stringify(result.report, null, 2));

// The calibration table the blur/glare gates' thresholds are read off of.
console.log(
  "\nname                          sharp   b1     b2     b3     b4   glare%  fold   detected",
);
for (const r of result.report) {
  const f = (s) => (s === null ? " null" : s.toFixed(3));
  const fold = r.gutterX === null ? "  —  " : `@${(r.gutterX / r.outW).toFixed(2)}`;
  console.log(
    `${r.name.padEnd(28)}${f(r.sharp[0])}  ${f(r.sharp[1])} ${f(r.sharp[2])} ${f(r.sharp[3])} ${f(r.sharp[4])}  ${(r.glare * 100).toFixed(1).padStart(5)}  ${fold}  ${r.detected ? "yes" : "NO"}`,
  );
}

await browser.close();
