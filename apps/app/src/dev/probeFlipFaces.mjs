/**
 * DEV PROBE — the mirrored/"upside down" page during a book turn.
 *
 *   npx vite --port 5199 --strictPort        # from apps/app
 *   node src/dev/probeFlipFaces.mjs
 *
 * WHAT IT CHECKS. A turning leaf has two faces lying in the SAME plane, and pre-fix nothing but
 * `backface-visibility: hidden` decided which one paints. An engine that flattens the leaf's 3D
 * context (playwright-webkit always; device WebKit whenever the leaf misses compositing, which
 * rapid flipping provokes) paints them in tree order and the BACK face — appended last — wins at
 * every angle: the reader sees the incoming page mirrored, then watches it swing correct as the
 * leaf lands. The fix decides the face in JS too, so the invariant this probe asserts is purely
 * DOM-observable:
 *
 *   whenever the flip layer is on screen, EXACTLY ONE face has computed visibility "visible",
 *   and (away from edge-on) it is the face the leaf's live rotation actually points at the reader.
 *
 * Pre-fix code fails this on the first held drag (both faces computed visible — which in a
 * flattened engine is exactly what paints). The probe drives REAL pointer input through the
 * harness reader: held drags, releases (the CSS-transition path the rAF watcher owns), a rapid
 * back-and-forth stress, and a one-up portrait leg for the blank-back-face case.
 */
import { webkit } from "playwright";

const LANDSCAPE = { width: 896, height: 414 };
const PORTRAIT = { width: 414, height: 896 };

/** In-page: find the flip layer, leaf and its two faces; report visibility + live angle. */
const pageHelpers = () => {
  const layer = [...document.querySelectorAll("div")].find(
    (d) => d.style.perspective && d.style.zIndex === "1001",
  );
  if (!layer) return { err: "no flip layer" };
  if (layer.style.display === "none" || layer.children.length < 2) return { idle: true };
  const leaf = layer.children[1];
  const faces = [...leaf.children].filter((c) => !c.style.boxShadow);
  if (faces.length !== 2) return { err: `leaf has ${faces.length} faces` };
  // makeFace: the back face carries its own half-turn in element style; the front carries none.
  const back = faces.find((f) => (f.style.transform || "").includes("180"));
  const front = faces.find((f) => f !== back);
  if (!back || !front) return { err: "faces indistinguishable" };
  const t = getComputedStyle(leaf).transform;
  let cos = 1;
  if (t && t !== "none") {
    const m = new DOMMatrix(t);
    // axis y turns show in m11, axis x in m22; the harness reader is horizontal (axis y) in
    // both orientations, but read the smaller of the two so either axis would be caught.
    cos = Math.abs(m.m11) <= Math.abs(m.m22) ? m.m11 : m.m22;
  }
  return {
    frontVis: getComputedStyle(front).visibility,
    backVis: getComputedStyle(back).visibility,
    cos,
  };
};

/** Judge one observation of a live leaf. Returns a violation string or null. */
const judgeState = (s) => {
  if (s.err) return s.err;
  if (s.idle) return "no leaf in the air";
  const fv = s.frontVis === "visible";
  const bv = s.backVis === "visible";
  if (fv && bv) return `BOTH faces visible (cos=${s.cos.toFixed(2)})`;
  if (!fv && !bv) return `NO face visible (cos=${s.cos.toFixed(2)})`;
  // near edge-on either face is fine — the swap frame
  if (Math.abs(s.cos) < 0.2) return null;
  const want = s.cos >= 0 ? "front" : "back";
  const got = fv ? "front" : "back";
  return want === got ? null : `wrong face: ${got} visible at cos=${s.cos.toFixed(2)}`;
};

/** In-page: sample the leaf every frame until the layer goes idle (or 1.2s), return violations. */
const sampleUntilLanded = async ([helpersSrc, judgeSrc]) => {
  const helpers = new Function(`return (${helpersSrc})()`);
  const judge = new Function("s", `return (${judgeSrc})(s)`);
  const out = [];
  const t0 = performance.now();
  await new Promise((done) => {
    const step = () => {
      const s = helpers();
      if (s.idle || performance.now() - t0 > 1200) return done(null);
      const v = judge(s);
      if (v) out.push(`${Math.round(performance.now() - t0)}ms ${v}`);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  return out;
};

const run = async () => {
  const browser = await webkit.launch();
  let failures = 0;
  const report = (label, verdict) => {
    console.log(`${verdict ? "FAIL" : "PASS"}  ${label}${verdict ? ` — ${verdict}` : ""}`);
    if (verdict) failures++;
  };

  const open = async (viewport, pages = 8) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      try {
        localStorage.setItem("tentacle.reader.pageAnim", "book");
      } catch {}
    });
    await page.goto(`http://localhost:5199/pdf-harness.html?pages=${pages}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
      timeout: 120000,
    });
    await page.waitForTimeout(900);
    return { ctx, page };
  };

  /** Drag from x0 to x1 at mid-height in steps, and leave the pointer DOWN. */
  const dragHold = async (page, x0, x1, y, steps = 12) => {
    await page.mouse.move(x0, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y);
      await page.waitForTimeout(12);
    }
    await page.waitForTimeout(60);
  };

  const held = (page) => page.evaluate(`(${pageHelpers})()`);
  const sampler = (page) =>
    page.evaluate(sampleUntilLanded, [`${pageHelpers}`, `${judgeState}`]);

  // --- spread (landscape): held drag, then the release transition -------------------------
  {
    const { ctx, page } = await open(LANDSCAPE);
    const y = LANDSCAPE.height / 2;
    await dragHold(page, 780, 420, y);
    const mid = await held(page);
    report("spread: face while a forward drag is HELD mid-turn", judgeState(mid));
    const [violations] = await Promise.all([sampler(page), page.mouse.up()]);
    report(
      "spread: faces through the release transition",
      violations.length ? violations.slice(0, 3).join(" | ") : null,
    );
    await ctx.close();
  }

  // --- spread: abandoned turn (drag a little, release → leaf swings back) ------------------
  {
    const { ctx, page } = await open(LANDSCAPE);
    const y = LANDSCAPE.height / 2;
    await dragHold(page, 780, 660, y, 6);
    const [violations] = await Promise.all([sampler(page), page.mouse.up()]);
    report(
      "spread: faces through an ABANDONED turn's return",
      violations.length ? violations.slice(0, 3).join(" | ") : null,
    );
    await ctx.close();
  }

  // --- rapid back-and-forth stress (the reported trigger) ---------------------------------
  {
    const { ctx, page } = await open(LANDSCAPE);
    const y = LANDSCAPE.height / 2;
    const all = [];
    for (let i = 0; i < 6; i++) {
      const fwd = i % 3 !== 2; // two forward, one back, repeated
      await dragHold(page, fwd ? 800 : 100, fwd ? 350 : 550, y, 5);
      const midV = judgeState(await held(page));
      if (midV && midV !== "no leaf in the air") all.push(`turn${i} held: ${midV}`);
      const [v] = await Promise.all([sampler(page), page.mouse.up()]);
      all.push(...v.map((x) => `turn${i}: ${x}`));
      await page.waitForTimeout(80);
    }
    report("spread: 6 rapid turns", all.length ? `${all.length} bad frames; first: ${all[0]}` : null);
    await ctx.close();
  }

  // --- one-up (portrait): the back face is a blank clone ----------------------------------
  {
    const { ctx, page } = await open(PORTRAIT);
    const y = PORTRAIT.height / 2;
    await dragHold(page, 380, 60, y);
    const mid = await held(page);
    report("one-up: face while a forward drag is HELD mid-turn", judgeState(mid));
    const [violations] = await Promise.all([sampler(page), page.mouse.up()]);
    report(
      "one-up: faces through the release transition",
      violations.length ? violations.slice(0, 3).join(" | ") : null,
    );
    await ctx.close();
  }

  await browser.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
};

run().catch((e) => {
  console.error(e);
  process.exit(2);
});
