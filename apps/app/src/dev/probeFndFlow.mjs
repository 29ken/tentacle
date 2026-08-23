/**
 * Drive the find → sheet → back flow of the FundamentalsBuilder harness.
 * Usage: node src/dev/probeFndFlow.mjs
 */
import { chromium } from "playwright";

const b = await chromium.launch();
const page = await (
  await b.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  })
).newPage();
await page.route("**/v1/**", (r) => r.abort());
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto("http://localhost:5233/fnd-harness.html");
await page.waitForSelector(".fnd-list");

// Search, pick a row -> sheet step
await page.fill('input[type="search"]', "g harm 2");
await page.locator(".fnd-row", { hasText: "G Harmonic minor · 2 oct" }).first().click();
await page.waitForSelector("text=← Find another exercise");
await page.waitForSelector('button.primary:has-text("Save to library")');
console.log("sheet step: back link + save present");
await page.waitForTimeout(2500); // let OSMD lazy-chunk render
await page.screenshot({
  path: "/Users/kenk/.claude/jobs/52dca8f7/tmp/fnd-sheet.png",
  animations: "disabled",
});

// Back -> same query, picked row highlighted
await page.click("text=← Find another exercise");
await page.waitForSelector(".fnd-list");
const q = await page.inputValue('input[type="search"]');
const sel = await page.locator(".fnd-row.selected").textContent();
console.log("back on find: query =", JSON.stringify(q), "| selected row =", sel?.trim());

// Suggestion pill -> sheet -> back shows pill selected
await page.fill('input[type="search"]', "");
await page.locator(".fnd-reco").first().click();
await page.waitForSelector("text=← Find another exercise");
await page.click("text=← Find another exercise");
const pillSel = await page.locator(".fnd-reco.selected").count();
console.log("suggestion pill selected after return:", pillSel);

// Build your own from an empty search
await page.fill('input[type="search"]', "zzzz");
await page.click(".fnd-build");
await page.waitForSelector("text=Your own exercise");
console.log("build-your-own opens the dials");
await b.close();
