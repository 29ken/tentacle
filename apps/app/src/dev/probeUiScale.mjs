// Compares the tablet --ui-scale rungs on the text-heavy tabs (Account, Community).
// Forces --ui-scale at runtime so one dev server yields before/shipped/proposed.
import { chromium } from "playwright";

const OUT = process.env.SHOT_DIR;
const BASE = "http://localhost:5199/";

const VARIANTS = [
  { name: "before", portrait: 1, landscape: 1 },
  { name: "shipped", portrait: 1.12, landscape: 1.2 },
  { name: "proposed", portrait: 1.06, landscape: 1.1 },
];
const SIZES = [
  { name: "portrait", width: 834, height: 1112 },
  { name: "landscape", width: 1194, height: 834 },
];
const TABS = ["account", "community"];

const seed = () => {
  const set = (k, v) => localStorage.setItem(k, v);
  set("tentacle.token", "probe-token");
  set(
    "tentacle.community.v1",
    JSON.stringify({
      user: {
        id: "u1",
        username: "ken",
        display_name: "Ken",
        avatar: null,
        level: 4,
      },
    }),
  );
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", "light");
  set("tentacle.skin", "classic");
};

const results = [];
const browser = await chromium.launch();

for (const size of SIZES) {
  for (const v of VARIANTS) {
    const scale = v[size.name];
    const ctx = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
    });
    // Catch-all FIRST so later stubs win; abort rather than fake a body.
    await ctx.route("**/v1/**", (r) => r.abort());
    await ctx.addInitScript(seed);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => results.push({ err: String(e) }));
    await page.goto(BASE, { waitUntil: "load" });
    await page.addStyleTag({ content: `:root { --ui-scale: ${scale} !important; }` });
    await page.waitForTimeout(5500);

    for (const tab of TABS) {
      await page.evaluate((t) => {
        document.querySelector(`[data-tab="${t}"]`)?.click();
      }, tab);
      await page.waitForTimeout(1400);
      const m = await page.evaluate(() => {
        const px = (el) =>
          el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null;
        const heading = document.querySelector("main h1, main h2, main h3");
        return {
          root: parseFloat(getComputedStyle(document.documentElement).fontSize),
          btn: px(document.querySelector("main button")),
          headingPx: heading
            ? parseFloat(getComputedStyle(heading).fontSize)
            : null,
          headingText: heading ? heading.textContent.slice(0, 24) : null,
          boundary: document.body.innerText.includes("Something went wrong"),
          overflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      results.push({ size: size.name, variant: v.name, scale, tab, ...m });
      await page.screenshot({
        path: `${OUT}/${size.name}-${tab}-${v.name}.png`,
        animations: "disabled",
        timeout: 90000,
      });
    }
    await ctx.close();
  }
}

await browser.close();
console.log(JSON.stringify(results, null, 1));
