/**
 * DEV PROBE — make the canvas encode come back BLANK on purpose, and check what a save does.
 *
 *   npx vite --port 5207 --strictPort        # from apps/app
 *   node src/dev/probeScanBlankEncode.mjs [webkit|chromium] [port]
 *
 * The failure this models cannot be produced by any input: it is a canvas whose backing store
 * the system declined to give us, which `putImageData` and `toBlob` both report as success and
 * which therefore reaches the library as a valid PDF of white pages. Rather than add a
 * dev-only hook to production code, the injection is a patched `toBlob` in an init script —
 * it paints the surface white before delegating, which is precisely what the real failure
 * looks like from the encoder's side.
 *
 * Two cases, and they are the whole contract of `encodeJpeg`'s check:
 *   TRANSIENT (one blank encode) → the retry saves the page; the scan is complete and inked.
 *   PERMANENT (every encode blank) → the save FAILS with a readable error, rather than pinning
 *   a scan whose pages are all white.
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PORT = Number(process.argv[3] ?? 5207);

/** Blank the surface for the next `window.__blankEncodes` page-sized encodes. */
const injectBlankEncodes = () => {
  const orig = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
    // Only page-sized surfaces: the small scratch canvases measure with getImageData anyway.
    if (window.__blankEncodes > 0 && this.width > 500) {
      window.__blankEncodes--;
      const ctx = this.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, this.width, this.height);
      }
    }
    return orig.call(this, cb, type, q);
  };
};

const saveScan = async (page, blanks) => {
  return page.evaluate(async (n) => {
    window.__blankEncodes = n;
    const { makeRealScanPdf } = await import("/src/dev/realScanPdf.ts");
    try {
      const { bytes, pageSizes } = await makeRealScanPdf(1);
      // Size is the tell: a white 1650x2200 page is almost pure run-length (~15KB), a page of
      // music at the same size is hundreds of KB. See pageInk's INK_SCREEN_MAX_BYTES.
      return { ok: true, bytes: bytes.length, pageSizes, injectionsLeft: window.__blankEncodes };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        injectionsLeft: window.__blankEncodes,
      };
    }
  }, blanks);
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({ viewport: { width: 414, height: 896 } });
  await ctx.addInitScript(injectBlankEncodes);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=1`, {
    waitUntil: "domcontentloaded",
  });

  console.log("BASELINE (no injection):   ", JSON.stringify(await saveScan(page, 0)));
  console.log("TRANSIENT (1 blank encode):", JSON.stringify(await saveScan(page, 1)));
  console.log("PERMANENT (all blank):     ", JSON.stringify(await saveScan(page, 99)));

  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
