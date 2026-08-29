/**
 * Drive the REAL Hatchery in a real browser and report what actually happens
 * when you press Draw — console errors, page errors, button state, and what is
 * on screen a moment later. This is the harness that catches what a store-level
 * test cannot: a render crash, a disabled button, a portal that paints nothing.
 *
 *   node scripts/hatch-probe.mjs --out /tmp/probe
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5197;
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const out = arg("out", "/tmp/probe");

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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  const errors = [];
  page.on("pageerror", (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text()}`);
  });

  await page.goto(`http://localhost:${PORT}/hatch-preview.html?app=1&stars=39`);
  await page.waitForSelector(".hx", { timeout: 20_000 });
  await page.waitForTimeout(600);

  // COMPOSITION CHECK. The real Hatchery is opened from the den, whose root
  // (.sk-collection) is fixed, inset:0 and OPAQUE. Mounting the Hatchery alone
  // — as this probe first did — cannot catch it being painted over. Stand a den
  // up behind it and ask the document what is actually on top.
  const stack = await page.evaluate(() => {
    const den = document.createElement("div");
    den.className = "sk-collection den";
    den.setAttribute("data-probe-den", "1");
    document.body.insertBefore(den, document.body.firstChild);
    const hx = document.querySelector(".hx");
    const r = hx.getBoundingClientRect();
    const hit = document.elementFromPoint(r.width / 2, r.height / 2);
    const denZ = getComputedStyle(den).zIndex;
    const hxZ = getComputedStyle(hx).zIndex;
    return { denZ, hxZ, topIsHatchery: !!hit && !!hit.closest(".hx") };
  });
  console.log("STACKING:", JSON.stringify(stack));

  const purse = await page.textContent(".hxb-purse").catch(() => "(none)");
  const buttons = await page.$$eval(".hxb-draw", (els) =>
    els.map((e) => ({ text: e.textContent.trim(), disabled: e.disabled })),
  );
  console.log("PURSE:", (purse || "").replace(/\s+/g, " ").trim());
  console.log("BUTTONS:", JSON.stringify(buttons));
  await page.screenshot({ path: join(out, "1-door.png") });

  // press Draw once
  const one = await page.$(".hxb-draw:not(.is-ten)");
  if (!one) {
    console.log("RESULT: no draw button found at all");
  } else if (await one.isDisabled()) {
    console.log("RESULT: draw button is DISABLED — the purse never reached the door");
  } else {
    await one.click();
    await page.waitForTimeout(900);
    const hasReveal = await page.$(".hx-reveal");
    const hasEgg = await page.$(".hx-egg-wrap");
    const hasCard = await page.$(".hx-card");
    console.log(`AFTER CLICK: reveal=${!!hasReveal} egg=${!!hasEgg} card=${!!hasCard}`);
    await page.screenshot({ path: join(out, "2-after-click.png") });
    await page.waitForTimeout(7000); // longer than a legendary timeline (5820ms)
    const card = await page.$(".hx-card");
    console.log(`AFTER WAIT: card=${!!card}`);
    if (card) console.log("CARD TEXT:", (await card.textContent()).replace(/\s+/g, " ").trim());
    await page.screenshot({ path: join(out, "3-card.png") });
  }

  console.log("\n--- ERRORS (" + errors.length + ") ---");
  for (const e of errors.slice(0, 15)) console.log(e);
} finally {
  await browser?.close();
  vite.kill();
}
