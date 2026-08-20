/**
 * DEV PROBE — does every save-to-library route actually ASK for a name, and does the name
 * that was typed end up on the document?
 *
 *   npx vite --port 5231 --strictPort        # from apps/app
 *   node src/dev/probeNameOnSave.mjs [webkit|chromium]
 *
 * WHY IT EXISTS: `askSheetName` is unit-tested, but what it is wired INTO is not — there is
 * no jsdom here, so nothing proves the import flow still completes with a real
 * `window.prompt` sitting in the middle of it, or that the typed name is what the Library
 * stores. This drives the real app: picks a real PDF through the real file input, answers
 * the real dialog, and reads the name back out of `tentacle.imports`.
 *
 * Run it under `webkit` — that is the engine inside the phone's WKWebView, and a prompt
 * raised after an `await` (the reader's "save a copy", the IMSLP capture) is exactly the
 * shape a browser could refuse.
 */
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const BASE = "http://localhost:5231";
const TYPED = "Probe Renamed This";

/** A one-page PDF with a MediaBox and nothing on it — enough for `pdfMeta` to report a page
 *  count and a first-page size, which is all the import path measures. */
function blankPdf() {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>",
    "<< /Length 0 >>\nstream\n\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const seed = () => {
  const set = (k, v) => localStorage.setItem(k, v);
  set("tentacle.token", "probe-token");
  set("tentacle.community.v1", JSON.stringify({ user: { id: 1, username: "probe", email: "p@x.com" } }));
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", "light");
  set("tentacle.skin", "classic");
};

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  await page.addInitScript(seed);
  // Catch-all FIRST (playwright matches routes in reverse registration order) and ABORT it:
  // a bogus 200 `{}` crashes components that expect their own shape.
  await page.route("**/api.jointentacle.com/**", (r) => r.abort());

  const asked = [];
  page.on("dialog", async (d) => {
    asked.push({ type: d.type(), message: d.message(), preset: d.defaultValue() });
    await d.accept(TYPED);
  });

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000); // the intro veil — never blind-click it away

  await page.locator('[aria-label="Library"]').click();
  await page.waitForTimeout(1200);

  // "+ New music" lives behind the add FAB (see library-add-fab).
  await page.locator('[aria-label*="Add"], [aria-label*="add"], .library-fab').first().click();
  await page.waitForTimeout(500);
  await page.locator(".library-fab-item", { hasText: /new music/i }).first().click();
  await page.waitForTimeout(800);

  // The input is hidden behind "Import a file"; setInputFiles drives it directly, which is
  // the same change event the button's .click() would produce.
  await page.locator('input[type="file"]').first().setInputFiles({
    name: "IMSLP123456-PMLP54321-Violin_I.pdf",
    mimeType: "application/pdf",
    buffer: blankPdf(),
  });
  await page.waitForTimeout(6000);

  const read = (needle) =>
    page.evaluate(
      (n) =>
        Object.keys(localStorage)
          .filter((k) => k.includes(n))
          .map((k) => localStorage.getItem(k)),
      needle,
    );

  const imports = await read("tentacle.imports");
  console.log("tentacle.imports:", JSON.stringify(imports));

  // --- leg 2: a generated Fundamentals sheet, which is stored by a different route ------
  // Back out of the reader the import opened, then ＋ → Fundamentals → Save to library.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  await page.locator('[aria-label*="Add"], [aria-label*="add"], .library-fab').first().click();
  await page.waitForTimeout(400);
  await page.locator(".library-fab-item", { hasText: /fundamentals/i }).first().click();
  await page.waitForTimeout(1500);
  // Fundamentals opens on the named corpus (search = WHAT); pick one to reach the
  // builder (= HOW), which is where "Save to library" lives.
  await page.getByRole("button", { name: /start here/i }).first().click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /save to library/i }).first().click();
  await page.waitForTimeout(2500);
  const sheets = await read("tentacle.generatedSheets");
  console.log("tentacle.generatedSheets:", JSON.stringify(sheets));

  console.log("DIALOGS ASKED:", JSON.stringify(asked, null, 2));

  const names = (rows) =>
    rows.flatMap((v) => {
      try {
        return JSON.parse(v).map((d) => d.title ?? d.sheet?.title);
      } catch {
        return [];
      }
    });
  const checks = {
    "import asked once, cleaned preset": asked[0]?.type === "prompt" && asked[0]?.preset === "Violin I",
    "import stored the typed name": names(imports).includes(TYPED),
    "fundamentals asked too": asked.length === 2 && asked[1]?.type === "prompt",
    "fundamentals preset is the generated name": !!asked[1]?.preset && asked[1].preset !== TYPED,
    "fundamentals stored the typed name": names(sheets).includes(TYPED),
  };
  for (const [what, pass] of Object.entries(checks)) console.log(pass ? `  ok  ${what}` : `  FAIL ${what}`);
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? "PASS" : "FAIL");
  await browser.close();
  process.exit(ok ? 0 : 1);
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
