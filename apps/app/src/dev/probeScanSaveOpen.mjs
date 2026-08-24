/**
 * DEV PROBE — the whole "Save" half of a scan, inside the real app.
 *
 *   npx vite --port 5207 --strictPort        # from apps/app
 *   node src/dev/probeScanSaveOpen.mjs [webkit|chromium] [port]
 *
 * `probeScanToReader.mjs` proves the BYTES are good by stubbing the store. This one keeps
 * the store: it builds a scan through the production pipeline, then runs exactly what
 * `ScanCapture.save()` runs after the pixels — `captureBytes(..., scannedPdfMeta(...))`
 * into `useImports`, then `openReader(saved)` — inside the running Library. So it covers
 * the pin/read round-trip and the reader mount that the harness bypasses.
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PORT = Number(process.argv[3] ?? 5207);

const seed = () => {
  const set = (k, v) => localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  set("tentacle.token", "probe-token");
  set("tentacle.community.v1", { user: { id: 1, handle: "probe", displayName: "Probe" } });
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", "light");
  set("tentacle.skin", "classic");
};

const inkSnapshot = () => {
  const inkOf = (el) => {
    const c = document.createElement("canvas");
    c.width = 160;
    c.height = 160;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 160, 160);
    try {
      ctx.drawImage(el, 0, 0, 160, 160);
    } catch {
      return -1;
    }
    const d = ctx.getImageData(0, 0, 160, 160).data;
    let dark = 0;
    for (let i = 0; i < 160 * 160; i++) {
      const l = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
      if (l < 250) dark++;
    }
    return +((dark / (160 * 160)) * 100).toFixed(2);
  };
  return {
    pages: [...document.querySelectorAll("[data-page][data-cssw]")].map((w) => {
      const host = w.firstElementChild;
      const c = host?.querySelector("canvas");
      const img = host?.querySelector("img");
      return {
        n: Number(w.dataset.page),
        canvas: c ? `${c.width}x${c.height}` : null,
        img: img ? `${img.naturalWidth}x${img.naturalHeight}` : null,
        ink: c ? inkOf(c) : img && img.naturalWidth ? inkOf(img) : null,
      };
    }),
    bodyText: document.body.innerText.slice(0, 400),
  };
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  await ctx.addInitScript(seed);
  const page = await ctx.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
  await page.route("**/v1/**", (r) => r.abort());

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  await page.locator('[aria-label="Library"]').click();
  await page.waitForTimeout(1500);

  const saved = await page.evaluate(async () => {
    const { makeRealScanPdf } = await import("/src/dev/realScanPdf.ts");
    const { captureBytes } = await import("/src/library/importCapture.ts");
    const { scannedPdfMeta } = await import("/src/library/scan/pipeline.ts");
    const { useReaderSession } = await import("/src/state/useReaderSession.ts");
    const { bytes, pageSizes } = await makeRealScanPdf(2);
    const res = await captureBytes(
      bytes,
      "scan.pdf",
      { title: "Probe scan", source: "scan" },
      scannedPdfMeta(pageSizes),
    );
    if (res.savedImport) useReaderSession.getState().openReader(res.savedImport);
    return {
      bytes: bytes.length,
      pageSizes,
      error: res.error ?? null,
      savedImport: res.savedImport ?? null,
    };
  });
  console.log("save result:", JSON.stringify(saved, null, 2));

  for (const t of [2, 5, 10, 20]) {
    await page.waitForTimeout(t === 2 ? 2000 : 3000);
    const s = await page.evaluate(inkSnapshot);
    console.log(
      `t~${t}s ` +
        (s.pages.length
          ? s.pages.map((p) => `p${p.n}:${p.canvas ?? p.img ?? "EMPTY"} ink=${p.ink ?? "-"}%`).join("  ")
          : `NO PAGE HOSTS — body: ${JSON.stringify(s.bodyText.slice(0, 160))}`),
    );
  }
  await page.screenshot({ path: "eval/scan/app-reader.png" });
  console.log("wrote eval/scan/app-reader.png");
  console.log("\n--- console tail ---");
  for (const l of logs.slice(-30)) console.log(l.slice(0, 220));
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
