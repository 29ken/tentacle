/**
 * Probe the Pencil-hover pointer in the real reader.
 *
 * There is no jsdom here, so `hoverCursor.ts` can be unit-tested but the DOM it drives cannot.
 * This mounts the real `PdfReader` (the `/pdf-harness.html` entry), arms each tool through the
 * real palette, dispatches a `pen` pointermove with `buttons: 0` — which is exactly what an
 * M-series iPad sends while the Pencil hovers above the glass — and reads back what the cursor
 * element actually paints. It also crops a screenshot per tool so the pointer can be SEEN.
 *
 * Two things the reader forces on the probe. The chrome auto-hides and goes
 * `pointer-events: none`, so palette buttons are clicked PROGRAMMATICALLY (`el.click()` still
 * reaches React's delegated listener); and a hover is a synthetic `pen` pointermove, because
 * playwright's mouse cannot say `pointerType: "pen"`.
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
        return {
          w: cs.width,
          h: cs.height,
          background: cs.backgroundColor,
          border: cs.borderTopWidth === "0px" ? "none" : `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
          boxShadow: cs.boxShadow,
          radius: cs.borderTopLeftRadius,
          color: cs.color,
          glyphText: svg ? [...svg.querySelectorAll("text")].map((t) => t.textContent).join("") : null,
          transform: cs.transform,
          rect: d.getBoundingClientRect().toJSON(),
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
    { name: "pen", steps: ["Pen"] },
    { name: "highlighter", steps: ["Highlighter"] },
    { name: "tape", steps: ["Tape"] },
    { name: "eraser", steps: ["Erase"] },
    { name: "stamp-mp", steps: ["Stamp", "Mezzo-piano"] },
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
    results.push({ tool: c.name, shown });
    const cx = box.left + box.width * 0.5;
    const cy = box.top + box.height * 0.45;
    await page.screenshot({
      path: `${OUT}/${c.name}.png`,
      clip: { x: Math.max(0, cx - 60), y: Math.max(0, cy - 60), width: 120, height: 120 },
    });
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
