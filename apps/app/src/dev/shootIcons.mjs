// Screenshot the icon contact sheet: node src/dev/shootIcons.mjs <url> <out.png>
import { chromium } from "playwright";

const [url = "http://localhost:5199/icons-harness.html", out = "icons-sheet.png"] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
page.on("pageerror", (e) => console.error("pageerror:", e.message));
page.on("console", (m) => { if (m.type() === "error") console.error("console:", m.text()); });
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForSelector("#done", { state: "attached", timeout: 30000 });
await page.waitForTimeout(400);
await page.screenshot({ path: out, fullPage: true });
console.log("wrote", out);
await browser.close();
