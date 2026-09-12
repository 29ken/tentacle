// Screenshots Account → Stats → "Your growth over time" on two stubbed accounts —
// a 3½-year veteran (paged session log) and a three-week beginner — phone + tablet,
// light + dark, and reports any sideways overflow. The four server reads the screen
// makes are answered from a deterministic seed; everything else under /v1/ is aborted.
// Run against a dev server: SHOT_DIR=… PORT=5241 node src/dev/probeGrowth.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const OUT = process.env.SHOT_DIR ?? "/tmp/growth-shots";
const BASE = `http://localhost:${process.env.PORT ?? "5241"}/`;
mkdirSync(OUT, { recursive: true });

/** Deterministic pseudo-random so every run seeds the same record. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const PIECES = [
  "Twinkle, Twinkle Little Star",
  "Lightly Row",
  "Song of the Wind",
  "Go Tell Aunt Rhody",
  "Bach — Minuet No. 1",
  "Bach — Minuet No. 2",
  "Bach — Minuet No. 3",
  "Gossec — Gavotte",
  "Dvořák — Humoresque",
  "Bach — Bourrée",
  "Vivaldi — Concerto in A minor, I",
  "Seitz — Concerto No. 2, III",
  "Bach — Gavotte in G minor",
  "Massenet — Méditation",
  "Kreisler — Liebesleid",
];

/** A stubbed account: `days` of history ending today, practising most days. */
function buildAccount({ days, seed }) {
  const rand = rng(seed);
  const now = new Date();
  const sessions = [];
  const repertoire = [];
  const lessons = [];
  let n = 0;
  let pieceIdx = 0;
  let nextPieceAt = days;
  for (let back = days; back >= 0; back--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    // A new piece every ~10 weeks; a lull each August; a break the first winter.
    if (back <= nextPieceAt && pieceIdx < PIECES.length) {
      repertoire.push({
        id: pieceIdx + 1,
        source: "library",
        ext_id: `p${pieceIdx}`,
        title: PIECES[pieceIdx],
        composer: null,
        instrument: "violin",
        kind: "piece",
        musicxml_url: "/x",
        created_at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 17, 5).toISOString(),
      });
      pieceIdx++;
      nextPieceAt = back - 60 - Math.floor(rand() * 30);
    }
    const lull = d.getMonth() === 7 || (back > days - 400 && back < days - 350);
    const p = lull ? 0.2 : d.getDay() === 0 || d.getDay() === 6 ? 0.8 : 0.65;
    if (back !== 0 && rand() >= p) continue;
    const count = 1 + (rand() < 0.3 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const started = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 16 + Math.floor(rand() * 5), Math.floor(rand() * 60));
      const minutes = 8 + Math.floor(rand() * 40);
      const graded = rand() < 0.6;
      const recent = pieceIdx > 0 ? PIECES[Math.max(0, pieceIdx - 1 - Math.floor(rand() * Math.min(3, pieceIdx)))] : null;
      const progress = (days - back) / Math.max(1, days);
      const score = Math.max(35, Math.min(98, Math.round(50 + progress * 40 + (rand() - 0.5) * 18)));
      sessions.push({
        id: `s${n++}`,
        started_at: started.toISOString(),
        ended_at: new Date(started.getTime() + minutes * 60_000).toISOString(),
        duration_minutes: minutes,
        source: graded ? "practice" : "studio",
        piece: recent ? { title: recent } : undefined,
        analyses: graded ? [{ kind: "performance_report", summary: { overall: score, pitch: score - 3, rhythm: score + 2 } }] : [],
      });
    }
    // A lesson roughly every fortnight once past the first month.
    if (back < days - 30 && d.getDay() === 2 && rand() < 0.5) {
      lessons.push({
        id: `l${lessons.length}`,
        createdAt: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 15, 0).toISOString(),
        title: ["Bow hold and open strings", "Shifting to third position", "Vibrato introduction", "Gavotte — phrasing", "Spiccato basics"][
          lessons.length % 5
        ],
        durationS: 2700,
        languages: ["en"],
        segments: [],
        summary: { corrected_transcript: "", headline: "", topics: [], teacher_feedback: [], practice_checklist: [], pieces: [], terms: [] },
      });
    }
  }
  sessions.sort((a, b) => (a.started_at > b.started_at ? -1 : 1));
  const totalMinutes = sessions.reduce((m, s) => m + s.duration_minutes, 0);
  const best = Math.max(...sessions.flatMap((s) => s.analyses.map((a) => a.summary.overall)), 0);
  const skills = ["intonation", "rhythm", "bow_control", "tone", "shifting", "vibrato"];
  const trends = skills.map((skill_id, i) => {
    const pts = [];
    const window = Math.min(days, 365);
    const start = 40 + i * 4;
    const gain = i === 4 ? 0 : 12 + i * 3;
    for (let k = 0; k <= 8; k++) {
      const at = new Date(now.getTime() - (window - (k * window) / 8) * 86_400_000).toISOString();
      pts.push({ at, level: Math.round(start + (gain * k) / 8 + (rand() - 0.5) * 3) });
    }
    return { skill_id, slope_per_week: i === 4 ? 0 : gain / (window / 7), points: days >= 60 ? pts : [], plateau: i === 4 && days >= 60 };
  });
  return {
    model: {
      user_id: 1,
      technical: { skills: {} },
      stats: { sessions_count: sessions.length, total_minutes: totalMinutes, current_streak_days: 4, best_overall_score: best || null },
      recommendations: [],
    },
    progress: {
      window_days: 365,
      trends,
      milestones: days >= 60 ? ["intonation crossed 70", "rhythm crossed 60"] : [],
      summary: "",
    },
    sessions,
    repertoire: repertoire.reverse(),
    lessons: lessons.reverse(),
    createdAt: new Date(now.getFullYear(), now.getMonth(), now.getDate() - days - 3).toISOString(),
  };
}

const ACCOUNTS = {
  veteran: buildAccount({ days: 3 * 365 + 190, seed: 11 }),
  young: buildAccount({ days: 19, seed: 5 }),
};

const seed = ({ theme, account }) => {
  const set = (k, v) => localStorage.setItem(k, v);
  set("tentacle.token", "probe-token");
  set(
    "tentacle.community.v1",
    JSON.stringify({
      user: { id: "u1", username: "ken", display_name: "Ken", avatar: null, total_minutes: 2570, created_at: account.createdAt },
    }),
  );
  set("tentacle.onboarded", "1");
  set("tentacle.welcome.v1", "1");
  set("tentacle.tour.v1", "1");
  set("tentacle.sheetPrefsSeen", "1");
  set("tentacle.theme", theme);
  set("tentacle.skin", "classic");
  set("tentacle.studio.v1", JSON.stringify({ version: 1, totals: { daily: {}, lifetimeMs: account.model.stats.total_minutes * 60_000 } }));
  set("tentacle.history.v1", JSON.stringify([]));
  const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
  const unlocked =
    account.sessions.length > 100
      ? { "first-note": ago(1200), "ten-runs": ago(1100), "streak-3": ago(1000), "streak-7": ago(700), "hundred-runs": ago(300) }
      : { "first-note": ago(15) };
  set(
    "tentacle.gamify.v1",
    JSON.stringify({ xp: 1840, bestStreak: 11, frozenDays: [], freezes: 2, questsDone: 41, lastSync: ago(0), unlocked }),
  );
  set("tentacle.lessons.v1", JSON.stringify({ version: 1, lessons: account.lessons, processingAcceptedAt: ago(500) }));
};

const results = [];
const browser = await chromium.launch();

async function settle(page) {
  for (let i = 0; i < 40; i++) {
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
    for (const el of document.querySelectorAll("main .panel, main .acct-growth, main .acct-growth *")) {
      if (el.scrollWidth > el.clientWidth + 1) bad.push(`${el.className.split(" ")[0] || el.tagName} ${el.scrollWidth}>${el.clientWidth}`);
    }
    return bad;
  });
}

async function shoot(page, name) {
  await page.waitForTimeout(500);
  const h = await page.evaluate(() => {
    let best = 0;
    for (const el of [document.scrollingElement, ...document.querySelectorAll("main, main *, .app-shell")]) {
      if (el) best = Math.max(best, el.scrollHeight);
    }
    return best;
  });
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width, height: Math.min(9000, h + 140) });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: "disabled", timeout: 90_000 });
  await page.setViewportSize(vp);
  await page.waitForTimeout(200);
  const bad = await overflow(page);
  const err = await page.evaluate(() => document.body.innerText.includes("Something went wrong"));
  results.push({ name, height: h, overflow: bad, boundary: err });
}

const RUNS = [
  { account: "veteran", size: "phone", theme: "light" },
  { account: "veteran", size: "phone", theme: "dark" },
  { account: "veteran", size: "tablet", theme: "light" },
  { account: "young", size: "phone", theme: "light" },
];
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 768, height: 1024 } };

for (const run of RUNS) {
  const account = ACCOUNTS[run.account];
  const ctx = await browser.newContext({ viewport: SIZES[run.size], deviceScaleFactor: 2, reducedMotion: "reduce" });
  // Register the catch-all FIRST: playwright matches routes newest-first.
  await ctx.route("**/v1/**", (r) => r.abort());
  const json = (r, body) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route("**/v1/student/model", (r) => json(r, account.model));
  await ctx.route("**/v1/student/progress**", (r) => json(r, account.progress));
  await ctx.route("**/v1/student/sessions**", (r) => {
    const u = new URL(r.request().url());
    const limit = Number(u.searchParams.get("limit") ?? 200);
    const before = u.searchParams.get("before");
    const page = account.sessions.filter((s) => !before || s.started_at < before).slice(0, limit);
    json(r, { sessions: page });
  });
  await ctx.route("**/v1/community/users/ken/repertoire", (r) => json(r, { repertoire: account.repertoire }));
  await ctx.addInitScript(seed, { theme: run.theme, account });
  const page = await ctx.newPage();
  const tag = `${run.account}-${run.size}-${run.theme}`;
  page.on("pageerror", (e) => results.push({ name: tag, pageerror: String(e) }));
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForTimeout(5500);
  await settle(page);
  await page.evaluate(() => document.querySelector('[data-tab="account"]')?.click());
  await page.waitForTimeout(1000);
  await settle(page);
  await page.evaluate(() => document.querySelector("#acct-tab-stats")?.click());
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelector('[aria-label="Open your growth over time"]')?.click());
  await page.waitForTimeout(2500);
  await shoot(page, `${tag}-growth`);
  if (run.account === "veteran" && run.size === "phone" && run.theme === "light") {
    // Open an older year and a month so the expanded states are in the shot.
    const opened = await page.evaluate(() => {
      const years = [...document.querySelectorAll(".acct-year-head")];
      if (years.length < 2) return false;
      years[1].click();
      return true;
    });
    if (opened) {
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const cols = document.querySelectorAll(".acct-year-open .acct-bar-btn.has-time");
        cols[Math.floor(cols.length / 2)]?.click();
      });
      await page.waitForTimeout(400);
      await shoot(page, `${tag}-growth-expanded`);
    }
  }
  await ctx.close();
}

await browser.close();
for (const r of results) console.log(JSON.stringify(r));
