/**
 * DEV PROBE — does what the scanner SAVES actually draw in the reader?
 *
 *   npx vite --port 5207 --strictPort        # from apps/app
 *   node src/dev/probeScanToReader.mjs [webkit|chromium] [pages] [port]
 *
 * Opens the PdfReader harness in `?real=1` mode — the PDF is built by the production
 * `scanPagesToPdf` at the scanner UI's own processing settings — then reports, per page,
 * whether the host holds pixels and how much ink the rendered page actually carries.
 * A blank scan and a healthy one both "render"; only the ink number tells them apart.
 */
import { chromium, webkit } from "playwright";
import { writeFileSync } from "node:fs";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PAGES = Number(process.argv[3] ?? 2);
const PORT = Number(process.argv[4] ?? 5207);

const snapshot = () => {
  const wrappers = [...document.querySelectorAll("[data-page][data-cssw]")];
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
    ready: window.__harness ?? null,
    pages: wrappers.map((w) => {
      const n = Number(w.dataset.page);
      const host = w.firstElementChild;
      const c = host?.querySelector("canvas");
      const img = host?.querySelector("img");
      return {
        n,
        canvas: c ? `${c.width}x${c.height}` : null,
        img: img ? `${img.naturalWidth}x${img.naturalHeight}` : null,
        ink: c ? inkOf(c) : img && img.naturalWidth ? inkOf(img) : null,
      };
    }),
    reader: window.__reader ?? null,
  };
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 3,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));

  await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}&real=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => window.__harness?.ready === true, { timeout: 180000 });
  const built = await page.evaluate(() => window.__harness.bytes);
  console.log(`built real scan PDF: ${built} bytes`);

  await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
    timeout: 120000,
  });
  for (const t of [2, 5, 10, 20]) {
    await page.waitForTimeout(t === 2 ? 2000 : 3000);
    const s = await page.evaluate(snapshot);
    console.log(
      `t~${t}s ` +
        s.pages
          .map((p) => `p${p.n}:${p.canvas ?? p.img ?? "EMPTY"} ink=${p.ink ?? "-"}%`)
          .join("  "),
    );
  }
  await page.screenshot({ path: "eval/scan/reader.png" });
  console.log("wrote eval/scan/reader.png");
  writeFileSync("eval/scan/reader-console.txt", logs.join("\n"));
  console.log("\n--- console tail ---");
  for (const l of logs.slice(-40)) console.log(l.slice(0, 220));
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
