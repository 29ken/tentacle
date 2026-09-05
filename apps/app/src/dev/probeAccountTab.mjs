// Screenshots the Account tab (Overview / Stats / History / the badge cabinet)
// on a seeded signed-in account, phone + tablet, light + dark, and reports any
// sideways overflow. Run against a dev server: SHOT_DIR=… PORT=5211 node src/dev/probeAccountTab.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const OUT = process.env.SHOT_DIR ?? "/tmp/account-shots";
const BASE = `http://localhost:${process.env.PORT ?? "5211"}/`;
mkdirSync(OUT, { recursive: true });

const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
];
const THEMES = ["light", "dark"];

/** Deterministic pseudo-random so every run seeds the same record. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function buildRecord() {
  const rand = rng(7);
  const now = new Date();
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const daily = {};
  let lifetimeMs = 0;
  for (let back = 0; back < 150; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    // Practise ~5 days in 7, more on weekends, a lull around day 40–52.
    const dow = d.getDay();
    const lull = back >= 40 && back < 52;
    const p = lull ? 0.25 : dow === 0 || dow === 6 ? 0.85 : 0.7;
    if (back === 0 || rand() < p) {
      const min = back === 0 ? 32 : 8 + Math.floor(rand() * (dow === 0 ? 70 : 45));
      daily[key(d)] = min * 60_000;
      lifetimeMs += min * 60_000;
    }
  }
  lifetimeMs += 22 * 3_600_000; // older practice the day buckets no longer hold

  const pieces = [
    { key: "own:Bach Minuet No. 3", title: "Bach — Minuet No. 3", base: 62, gain: 0.9 },
    { key: "builtin:twinkle", title: "Twinkle, Twinkle Little Star", base: 84, gain: 0.3 },
    { key: "scale:G major (2 octaves)", title: "G major (2 octaves)", base: 70, gain: 0.5 },
    { key: "own:Gossec Gavotte", title: "Gossec — Gavotte", base: 55, gain: 1.2 },
    { key: "own:Humoresque", title: "Dvořák — Humoresque", base: 48, gain: 0.6 },
  ];
  const runs = [];
  const days = Object.keys(daily).sort();
  let n = 0;
  for (const day of days) {
    if (rand() < 0.45) continue;
    const takes = 1 + (rand() < 0.35 ? 1 : 0);
    for (let t = 0; t < takes; t++) {
      const p = pieces[Math.floor(rand() * pieces.length)];
      const idx = days.indexOf(day);
      const score = Math.max(30, Math.min(99, Math.round(p.base + idx * p.gain * 0.3 + (rand() - 0.5) * 14)));
      const [y, m, dd] = day.split("-").map(Number);
      const hour = rand() < 0.6 ? 18 + Math.floor(rand() * 4) : 8 + Math.floor(rand() * 8);
      const date = new Date(y, m - 1, dd, hour, Math.floor(rand() * 60)).toISOString();
      const live = rand() < 0.3;
      const total = 24 + Math.floor(rand() * 20);
      const green = Math.round((total * score) / 100);
      const red = Math.floor((total - green) * 0.4);
      runs.push({
        id: `r${n++}`,
        key: p.key,
        title: p.title,
        date,
        kind: live ? "live" : "upload",
        bpm: live ? undefined : 60 + Math.floor(rand() * 6) * 8,
        overall: score,
        grades: { green, yellow: total - green - red, red, missing: 0 },
        note: rand() < 0.15 ? "Felt steadier in the second half." : undefined,
      });
    }
  }
  runs.sort((a, b) => (a.date > b.date ? -1 : 1));
  return { daily, lifetimeMs, runs: runs.slice(0, 200) };
}

const record = buildRecord();
const newest = record.runs[0]?.date ?? "";

const seed = ({ theme, skin, record, newest }) => {
  const set = (k, v) => localStorage.setItem(k, v);
  set("tentacle.token", "probe-token");
  set(
    "tentacle.community.v1",
    JSON.stringify({ user: { id: "u1", username: "ken", display_name: "Ken", avatar: null, total_minutes: 2570 } }),
  );
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", theme);
  set("tentacle.skin", skin);
  set("tentacle.studio.v1", JSON.stringify({ version: 1, totals: { daily: record.daily, lifetimeMs: record.lifetimeMs } }));
  set("tentacle.history.v1", JSON.stringify(record.runs));
  const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
  set(
    "tentacle.gamify.v1",
    JSON.stringify({
      xp: 1840,
      bestStreak: 11,
      frozenDays: [],
      freezes: 2,
      questsDone: 41,
      lastSync: newest,
      unlocked: { "first-note": ago(80), "ten-runs": ago(60), "streak-3": ago(3) },
    }),
  );
  if (skin === "deep") {
    set(
      "tentacle.deep.v1",
      JSON.stringify({ adopted: ago(70), collected: [], hatchSeen: true, encounterSeen: true, eggArrived: true, grownTo: 4 }),
    );
  }
};

const results = [];
const browser = await chromium.launch();

async function settle(page) {
  // Drain any celebration toasts the first sync raised (each tap dismisses
  // one), and turn down the streak-restore offer the seeded gap provokes.
  for (let i = 0; i < 60; i++) {
    const gone = await page.evaluate(() => {
      const letGo = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Let it go");
      if (letGo) {
        letGo.click();
        return false;
      }
      const t = document.querySelector(".celebrate");
      if (!t) return true;
      t.click();
      return false;
    });
    if (gone) break;
    await page.waitForTimeout(120);
  }
}

async function overflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const bad = [];
    if (doc.scrollWidth > doc.clientWidth) bad.push(`document ${doc.scrollWidth}>${doc.clientWidth}`);
    for (const el of document.querySelectorAll("main .panel, main .acct-tile, main .acct-heat")) {
      if (el.scrollWidth > el.clientWidth + 1) bad.push(`${el.className.split(" ")[0]} ${el.scrollWidth}>${el.clientWidth}`);
    }
    return bad;
  });
}

async function shoot(page, name) {
  await page.waitForTimeout(500);
  // The shell scrolls inside itself, so `fullPage` captures a blank document;
  // grow the viewport to the tallest scroller instead and shoot that.
  const h = await page.evaluate(() => {
    let best = 0;
    for (const el of [document.scrollingElement, ...document.querySelectorAll("main, main *, .app-shell")]) {
      if (el) best = Math.max(best, el.scrollHeight);
    }
    return best;
  });
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width, height: Math.min(7000, h + 140) });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: "disabled", timeout: 90_000 });
  await page.setViewportSize(vp);
  await page.waitForTimeout(200);
  const bad = await overflow(page);
  const err = await page.evaluate(() => document.body.innerText.includes("Something went wrong"));
  results.push({ name, overflow: bad, boundary: err });
}

for (const size of SIZES) {
  for (const theme of THEMES) {
    for (const skin of size.name === "phone" && theme === "light" ? ["classic", "deep"] : ["classic"]) {
      const ctx = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 2,
        reducedMotion: "reduce",
      });
      // Only the API. A broader pattern (e.g. **/community/**) also matches the
      // dev server's own module URLs and the app never boots.
      await ctx.route("**/v1/**", (r) => r.abort());
      await ctx.addInitScript(seed, { theme, skin, record, newest });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => results.push({ name: `${size.name}-${theme}-${skin}`, pageerror: String(e) }));
      await page.goto(BASE, { waitUntil: "load" });
      await page.waitForTimeout(5500);
      await settle(page);
      await page.evaluate(() => document.querySelector('[data-tab="account"]')?.click());
      await page.waitForTimeout(1200);
      await settle(page);
      const tag = `${size.name}-${theme}-${skin}`;
      await shoot(page, `${tag}-1-overview`);

      await page.evaluate(() => document.querySelector("#acct-tab-stats")?.click());
      await page.waitForTimeout(600);
      await shoot(page, `${tag}-2-stats`);

      await page.evaluate(() => document.querySelector("#acct-tab-history")?.click());
      await page.waitForTimeout(600);
      // Open the first piece so the expanded body is in the shot.
      await page.evaluate(() => document.querySelector(".acct-piece")?.click());
      await page.waitForTimeout(400);
      await shoot(page, `${tag}-3-history-pieces`);

      await page.evaluate(() => {
        const btn = [...document.querySelectorAll(".acct-sub .segment")].find((b) => b.textContent?.includes("By day"));
        btn?.click();
      });
      await page.waitForTimeout(500);
      await shoot(page, `${tag}-4-history-days`);

      if (skin === "classic" && theme === "light") {
        await page.evaluate(() => document.querySelector("#acct-tab-overview")?.click());
        await page.waitForTimeout(500);
        await page.evaluate(() => document.querySelector('[aria-label="Open the achievement cabinet"]')?.click());
        await page.waitForTimeout(900);
        await shoot(page, `${tag}-5-badges`);
      }
      await ctx.close();
    }
  }
}

await browser.close();
for (const r of results) console.log(JSON.stringify(r));
