/**
 * Probe the Pencil-hover pointer in the real reader — and check it against the ink it previews.
 *
 * There is no jsdom here, so `hoverCursor.ts` can be unit-tested but the DOM it drives cannot.
 * This mounts the real `PdfReader` (the `/pdf-harness.html` entry), arms each tool through the
 * real palette, dispatches a `pen` pointermove with `buttons: 0` — which is exactly what an
 * M-series iPad sends while the Pencil hovers above the glass — and reads back what the cursor
 * element actually paints. It also crops a screenshot per tool so the pointer can be SEEN.
 *
 * THE MEASUREMENT THAT MATTERS. Reading the cursor alone only proves the cursor is *something*;
 * the requirement is that it is the MARK. So for every tool that draws a line, the probe then
 * draws one — a synthetic pen stroke, dead horizontal, at the same zoom — and measures the
 * committed path's client bounding box. A horizontal stroke's box HEIGHT is its on-glass width
 * (round caps only extend it sideways), and the hover element is `position: fixed`, so both
 * numbers are in the same glass pixels and can be compared directly. `deltaPx` is the lie the
 * pointer is telling; it should be zero. The stroke is undone before the next case so the page
 * goes back to bare.
 *
 * Two things the reader forces on the probe. The chrome auto-hides and goes
 * `pointer-events: none`, so palette buttons are clicked PROGRAMMATICALLY (`el.click()` still
 * reaches React's delegated listener); and both the hover and the stroke are synthetic `pen`
 * events, because playwright's mouse cannot say `pointerType: "pen"`.
 *
 * Usage: cd apps/app && npx vite --port 5203 --strictPort &  node src/dev/probeHoverCursor.mjs
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const PORT = Number(process.argv[2] ?? 5203);
const OUT = process.argv[3] ?? "/tmp/hover-cursor";
mkdirSync(OUT, { recursive: true });

/** Fire a pointermove that looks like a HOVERING Apple Pencil. React's root listener picks it up. */
const hoverAt = async (page, x, y) =>
  page.evaluate(
    ([cx, cy]) => {
      const target = [...document.querySelectorAll("svg")].find((s) => {
        const r = s.getBoundingClientRect();
        return r.width > 200 && r.height > 200;
      });
      if (!target) throw new Error("no page svg");
      const r = target.getBoundingClientRect();
      target.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 7,
          pointerType: "pen",
          isPrimary: true,
          buttons: 0,
          pressure: 0,
          clientX: r.left + r.width * cx,
          clientY: r.top + r.height * cy,
        }),
      );
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    },
    [x, y],
  );

/**
 * Draw one dead-horizontal pen stroke and measure the mark it commits, in glass pixels.
 *
 * Pressure is a steady mid press — the same `FOUNTAIN_FALLBACK_PRESSURE` the reader assumes when a
 * pointer reports none — so the fountain's variable width is constant along this stroke and is
 * exactly the width its hover disc claims.
 *
 * NOT measured with `getBoundingClientRect`: on an SVG shape Chromium returns the *geometry* box,
 * stroke excluded, so a perfectly horizontal line measures zero high. The width is taken from the
 * mark's own `stroke-width` mapped through `getScreenCTM`, which is the real number the browser
 * paints with, ancestor zoom and all. A fountain stroke has no stroke width — it is a FILLED
 * variable-width outline — so there the geometry box IS the width.
 */
const drawAndMeasure = async (page, y) => {
  // Draw and measure in SEPARATE evaluates. React's commit lands the mark's `<path>` after the
  // handler returns, so a measurement taken in the same turn as the `pointerup` finds nothing.
  await page.evaluate((cy) => {
    const svg = [...document.querySelectorAll("svg")].find((s) => {
      const r = s.getBoundingClientRect();
      return r.width > 200 && r.height > 200;
    });
    if (!svg) throw new Error("no page svg");
    const r = svg.getBoundingClientRect();
    window.__beforePaths = new Set([...svg.querySelectorAll("path")]);
    const y0 = r.top + r.height * cy;
    const x0 = r.left + r.width * 0.25;
    const x1 = r.left + r.width * 0.75;
    const mk = (type, cx, down) =>
      new PointerEvent(type, {
        pointerId: 9,
        pointerType: "pen",
        isPrimary: true,
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: cx,
        clientY: y0,
        buttons: down ? 1 : 0,
        pressure: down ? 0.5 : 0,
        width: 1,
        height: 1,
      });
    svg.dispatchEvent(mk("pointerdown", x0, true));
    for (let i = 1; i <= 10; i += 1) svg.dispatchEvent(mk("pointermove", x0 + ((x1 - x0) * i) / 10, true));
    svg.dispatchEvent(mk("pointerup", x1, false));
  }, y);
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const svg = [...document.querySelectorAll("svg")].find((s) => {
      const r = s.getBoundingClientRect();
      return r.width > 200 && r.height > 200;
    });
    if (!svg) return { error: "no page svg" };
    const before = window.__beforePaths ?? new Set();
    // The committed mark is whichever path is new and actually has geometry (the live path is
    // cleared to an empty `d` on commit, so it never wins this).
    const fresh = [...svg.querySelectorAll("path")].filter((p) => !before.has(p) && (p.getAttribute("d") ?? "").length > 0);
    const path = fresh[fresh.length - 1];
    if (!path) return { error: "nothing committed" };
    const cs = getComputedStyle(path);
    const m = path.getScreenCTM();
    const k = m ? Math.hypot(m.a, m.b) : 1;
    const filled = cs.stroke === "none" && cs.fill !== "none";
    const width = filled ? path.getBBox().height : Number.parseFloat(cs.strokeWidth);
    return {
      drawnPx: Number((width * k).toFixed(2)),
      how: filled ? "filled outline (bbox)" : "stroke-width x CTM",
      stroke: cs.stroke,
      fill: cs.fill,
      strokeOpacity: cs.strokeOpacity,
    };
  });
};

/**
 * Measure the pointer and the stroke OFF THE PIXELS, in one screenshot.
 *
 * The DOM numbers above can only prove the two computations agree; this proves the two things a
 * player actually looks at agree. The shot catches the hover disc floating a fixed distance ABOVE
 * the ink it previews, so a single column of pixels crosses both: two runs of non-background
 * pixels, whose heights are the pointer's diameter and the stroke's thickness, and whose mean
 * colours are the pointer's colour and the ink's. Anti-aliasing pads both runs by the same
 * fraction of a pixel, so the comparison stays honest.
 */
const measureRuns = async (page, png, gapPx, dpr, expect) =>
  page.evaluate(
    async ([dataUrl, gap, scale, want]) => {
      const im = new Image();
      im.src = dataUrl;
      await im.decode();
      const c = document.createElement("canvas");
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(im, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
      const px = (x, y) => {
        const i = (y * width + x) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };
      // The paper is whatever the top-left corner of the crop is — the crop is placed on blank page.
      const bg = px(1, 1);
      const isInk = (p) => Math.max(...p.map((v, j) => Math.abs(v - bg[j]))) > 14;
      const col = Math.round(width / 2);
      const runs = [];
      let start = -1;
      for (let y = 0; y < height; y += 1) {
        const ink = isInk(px(col, y));
        if (ink && start < 0) start = y;
        if ((!ink || y === height - 1) && start >= 0) {
          const end = ink ? y + 1 : y;
          const mid = px(col, Math.floor((start + end) / 2));
          runs.push({ topPx: start / scale, heightPx: Number(((end - start) / scale).toFixed(2)), rgb: mid });
          start = -1;
        }
      }
      // The page is PRINTED MUSIC, so most runs in this column are staff lines. The two that
      // matter are picked by POSITION, not by colour: the crop is placed so the pointer's centre
      // is `want.pointerAt` down from the top and the stroke's centre `want.strokeAt`. Colour
      // matching was tried and is wrong here — the pointer often floats over a printed staff line,
      // so a TRANSLUCENT highlighter darkens against it and stops resembling its own swatch, which
      // is correct behaviour and would have been read as a miss.
      const containing = (y) => runs.find((r) => y >= r.topPx && y <= r.topPx + r.heightPx) ?? null;
      const pointer = containing(want.pointerAt);
      const stroke = containing(want.strokeAt);
      // What the ink's swatch SHOULD composite to over bare paper, for the colour comparison.
      const over = want.rgb.map((v, j) => Math.round(v * want.opacity + bg[j] * (1 - want.opacity)));
      return {
        gap,
        bg,
        wantOverPaper: over,
        pointerPx: pointer?.heightPx ?? null,
        strokePx: stroke?.heightPx ?? null,
        pointerRgb: pointer?.rgb ?? null,
        strokeRgb: stroke?.rgb ?? null,
        allRuns: runs,
      };
    },
    [`data:image/png;base64,${png.toString("base64")}`, gapPx, dpr, expect],
  );

/**
 * Place a stamp with one tap and measure the LABEL it lands, in glass pixels.
 *
 * This is the check the glyph preview needs and the disc checks do not: a stamp's box is always
 * the stamp height, so comparing boxes proves nothing — what differed was the artwork INSIDE the
 * box. The palette tile steps a long label down to fit its tile, the page does not, and the hover
 * preview used to be rendered at the tile's fit. So both `<text>` elements are measured, not their
 * containers.
 */
const placeAndMeasure = async (page, x, y) => {
  await page.evaluate(
    ([cx, cy]) => {
      const svg = [...document.querySelectorAll("svg")].find((s) => {
        const r = s.getBoundingClientRect();
        return r.width > 200 && r.height > 200;
      });
      if (!svg) throw new Error("no page svg");
      const r = svg.getBoundingClientRect();
      window.__beforeTexts = new Set([...svg.querySelectorAll("text")]);
      const px = r.left + r.width * cx;
      const py = r.top + r.height * cy;
      const mk = (type, down) =>
        new PointerEvent(type, {
          pointerId: 11,
          pointerType: "pen",
          isPrimary: true,
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: px,
          clientY: py,
          buttons: down ? 1 : 0,
          pressure: down ? 0.5 : 0,
          width: 1,
          height: 1,
        });
      svg.dispatchEvent(mk("pointerdown", true));
      svg.dispatchEvent(mk("pointerup", false));
    },
    [x, y],
  );
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const svg = [...document.querySelectorAll("svg")].find((s) => {
      const r = s.getBoundingClientRect();
      return r.width > 200 && r.height > 200;
    });
    if (!svg) return { error: "no page svg" };
    const before = window.__beforeTexts ?? new Set();
    const el = [...svg.querySelectorAll("text")].filter((t) => !before.has(t)).pop();
    if (!el) return { error: "nothing placed" };
    const box = el.getBoundingClientRect();
    return {
      text: el.textContent,
      fontPx: Number.parseFloat(getComputedStyle(el).fontSize),
      inkHeightPx: Number(box.height.toFixed(2)),
      inkWidthPx: Number(box.width.toFixed(2)),
    };
  });
};

/** What the hover elements are painting right now. */
const readCursor = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('div[aria-hidden="true"]')]
      .filter((d) => {
        const cs = getComputedStyle(d);
        return cs.position === "fixed" && cs.pointerEvents === "none" && cs.zIndex === "1001";
      })
      .filter((d) => getComputedStyle(d).display !== "none")
      .map((d) => {
        const cs = getComputedStyle(d);
        const svg = d.querySelector("svg");
        const rect = d.getBoundingClientRect();
        return {
          w: cs.width,
          h: cs.height,
          background: cs.backgroundColor,
          opacity: cs.opacity,
          border: cs.borderTopWidth === "0px" ? "none" : `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
          boxShadow: cs.boxShadow,
          radius: cs.borderTopLeftRadius,
          color: cs.color,
          glyphText: svg ? [...svg.querySelectorAll("text")].map((t) => t.textContent).join("") : null,
          // The LABEL's painted size, not the box's — see `placeAndMeasure`. The glyph art is
          // CSS-scaled, so the client rect is already in the pixels the label occupies on glass.
          glyphInkPx: svg?.querySelector("text")
            ? Number(svg.querySelector("text").getBoundingClientRect().height.toFixed(2))
            : null,
          // The glyph is CSS-scaled from its art size, so its painted size is the rect, not `w`.
          paintedPx: Number(rect.height.toFixed(2)),
          transform: cs.transform,
          rect: rect.toJSON(),
        };
      }),
  );

const run = async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=3&px=1200`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__harness?.ready === true, null, { timeout: 60_000 });
  await page.waitForTimeout(2500);

  /** Click a palette control past the sleeping chrome's `pointer-events: none`. */
  const tap = async (label) => {
    const ok = await page.evaluate((l) => {
      const el = document.querySelector(`[aria-label="${l}"]`);
      if (!el) return false;
      el.click();
      return true;
    }, label);
    if (!ok) throw new Error(`no control labelled "${label}"`);
    await page.waitForTimeout(250);
  };

  const cases = [
    { name: "pen", steps: ["Pen", "Ball pen"], draws: true },
    { name: "pen-bold", steps: ["Pen", "Bold"], draws: true, then: ["Pen", "Fine"] },
    { name: "fountain", steps: ["Pen", "Fountain pen"], draws: true, then: ["Pen", "Ball pen"] },
    { name: "highlighter", steps: ["Highlighter"], draws: true },
    { name: "tape", steps: ["Tape"], draws: true },
    { name: "text", steps: ["Text"] },
    { name: "eraser", steps: ["Erase"] },
    { name: "stamp-mp", steps: ["Stamp", "Mezzo-piano"], places: true },
    // The long label is the case the tile fit used to shrink to a fifth of its landing size.
    { name: "stamp-a-tempo", steps: ["Stamp", "A tempo"], places: true },
    { name: "stamp-fermata", steps: ["Stamp", "Fermata"] },
  ];

  const results = [];
  for (const c of cases) {
    try {
      for (const s of c.steps) await tap(s);
    } catch (err) {
      results.push({ tool: c.name, error: err.message });
      continue;
    }
    const box = await hoverAt(page, 0.5, 0.45);
    await page.waitForTimeout(120);
    const shown = await readCursor(page);
    const cx = box.left + box.width * 0.5;
    const cy = box.top + box.height * 0.45;
    await page.screenshot({
      path: `${OUT}/${c.name}.png`,
      clip: { x: Math.max(0, cx - 60), y: Math.max(0, cy - 60), width: 120, height: 120 },
    });

    const row = { tool: c.name, shown };
    if (c.draws) {
      // Draw well below the hover point so the fresh ink cannot land under the cropped screenshot.
      const drawn = await drawAndMeasure(page, 0.7);
      await page.waitForTimeout(150);
      const hoverPx = Number.parseFloat(shown[0]?.w ?? "NaN");
      row.drawn = drawn;
      row.hoverPx = hoverPx;
      row.deltaPx = Number.isFinite(hoverPx) && drawn.drawnPx ? Number((hoverPx - drawn.drawnPx).toFixed(2)) : null;

      // Now park the pointer a fixed distance ABOVE the stroke and shoot both together, so the
      // claim can be checked against pixels rather than against two of our own computations.
      const GAP = 34;
      const strokeY = box.top + box.height * 0.7;
      await hoverAt(page, 0.5, 0.7 - GAP / box.height);
      await page.waitForTimeout(120);
      const clip = {
        x: Math.round(box.left + box.width * 0.5 - 40),
        y: Math.round(strokeY - GAP - 30),
        width: 80,
        height: GAP + 60,
      };
      const shot = await page.screenshot({ path: `${OUT}/${c.name}-vs-stroke.png`, clip });
      const swatch = (shown[0]?.background ?? "").match(/\d+/g)?.map(Number) ?? [0, 0, 0];
      row.pixels = await measureRuns(page, shot, GAP, 2, {
        rgb: swatch.slice(0, 3),
        opacity: Number.parseFloat(shown[0]?.opacity ?? "1"),
        // Where each centre lands inside the crop, from the clip's own geometry below.
        pointerAt: 30,
        strokeAt: GAP + 30,
      });
      await tap("Undo");
    }
    if (c.places) {
      row.placed = await placeAndMeasure(page, 0.5, 0.7);
      const hoverInk = shown[0]?.glyphInkPx ?? null;
      row.glyphInkPx = hoverInk;
      row.glyphDeltaPx =
        hoverInk && row.placed?.inkHeightPx ? Number((hoverInk - row.placed.inkHeightPx).toFixed(2)) : null;
      await page.screenshot({
        path: `${OUT}/${c.name}-placed.png`,
        clip: {
          x: Math.max(0, box.left + box.width * 0.5 - 60),
          y: Math.max(0, box.top + box.height * 0.7 - 30),
          width: 120,
          height: 60,
        },
      });
      await tap("Undo");
    }
    results.push(row);
    for (const s of c.then ?? []) await tap(s);
  }

  // …and the pointer must vanish when the Pencil leaves the page.
  await page.evaluate(() => {
    const target = [...document.querySelectorAll("svg")].find((s) => s.getBoundingClientRect().width > 200);
    // React synthesises leave/enter from pointerout/pointerover at the root, so a bare
    // `pointerleave` (which does not bubble) never reaches the handler — send the out.
    target?.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        composed: true,
        pointerType: "pen",
        pointerId: 7,
        relatedTarget: document.body,
      }),
    );
  });
  await page.waitForTimeout(150);
  results.push({ tool: "after pointerleave", shown: await readCursor(page) });

  console.log(JSON.stringify(results, null, 2));
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
