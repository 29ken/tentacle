/**
 * DEV PROBE — can an Apple Pencil still turn the page while a WRITER TOOL IS ARMED?
 *
 *   npx vite --port 5211 --strictPort        # from apps/app
 *   node src/dev/probePenTurn.mjs webkit 5211 instant
 *
 * THE BUG IT WAS WRITTEN FOR (Ken, on the iPad): arm the eraser and put the Pencil straight
 * down — the reader turned the page instead of erasing. The per-page marks overlay catches every
 * contact ON a page, but the bare surface either side of one (the grey letterbox a fitted page
 * leaves, the seam between two, the safe-area padding) is the reader's own scroll container, and
 * its pointer handler used to hand ANY contact to the page-turn navigator without asking who was
 * allowed to write.
 *
 * WHY A PROBE AND NOT A UNIT TEST: there is no jsdom here, so nothing about which handler claims a
 * pointer can be asserted in vitest — only the pure policy table (`layout/penRouting.test.ts`).
 * And `pointerType: "pen"` cannot be produced by playwright's input APIs at all, so the gesture is
 * dispatched as synthetic `PointerEvent`s with `pointerType: "pen"`: they bubble to React's root
 * exactly as the engine's own do, which is enough to prove WHICH path the reader sends them down.
 *
 * It therefore proves the ROUTING half only. Run it with `instant` (or `book`), where the turn is
 * driven entirely from the pointer stream and a synthetic gesture can perform it end to end. Under
 * `slide` a one-finger turn at fit is the browser's native scroll-snap, which no synthetic event
 * can start — a clean run there proves nothing, so it is not the mode to probe.
 *
 * A "turn" is read from the container's own scroll offset, not from the page counter, so a settle
 * that lands mid-flight is still visible.
 */
// node src/dev/probePenTurn.mjs [webkit|chromium] [port] [instant|book|slide]
import { chromium, webkit } from "playwright";

const engine = process.argv[2] === "chromium" ? chromium : webkit;
const PORT = Number(process.argv[3] ?? 5211);
const ANIM = process.argv[4] ?? "instant";
const PAGES = 8;

/** The reader's scroll container: the one div that scrolls and holds the page wrappers. */
const scrollerJs = () =>
  [...document.querySelectorAll("div")].find(
    (d) =>
      (d.scrollWidth > d.clientWidth + 10 || d.scrollHeight > d.clientHeight + 10) &&
      d.querySelector("[data-cssw]"),
  );

const run = async () => {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));

  // A Pencil HAS been seen on this install and the user is in Pencil-only mode — Ken's iPad, and
  // the only state the bug lives in: with "Draw with finger" ON the finger is the writer and the
  // surface handler stands down for everyone (`fingerDrawLock`). Written before the reader opens
  // its tools, because that is when the preference is read (`syncPenModeForOpen`).
  await page.addInitScript(() => {
    localStorage.setItem("tentacle.pencilSeen", "1");
    localStorage.setItem("tentacle.pencilOnly", "1");
  });

  await page.goto(`http://localhost:${PORT}/pdf-harness.html?pages=${PAGES}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-page]").length > 0, {
    timeout: 120000,
  });
  await page.waitForTimeout(2500);

  // The page-turn animation decides WHO turns the page: `instant`/`book` are hand-driven from the
  // pointer stream (what this probe can drive), `slide` leans on native scroll-snap.
  await page.evaluate(async (anim) => {
    const m = await import("/src/state/useReaderPrefs.ts");
    m.useReaderPrefs.getState().setPageAnim(anim);
  }, ANIM);
  await page.waitForTimeout(400);

  /** Wake the auto-hiding chrome: tap the sheet until the tools button is really hittable. */
  const wakeChrome = async (label) => {
    for (let i = 0; i < 8; i += 1) {
      const hit = await page.evaluate((l) => {
        const b = document.querySelector(`[aria-label="${l}"]`);
        if (!b) return false;
        const r = b.getBoundingClientRect();
        if (r.width === 0) return false;
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return !!at && (at === b || b.contains(at));
      }, label);
      if (hit) return true;
      await page.mouse.click(207, 500);
      await page.waitForTimeout(350);
    }
    return false;
  };

  const click = async (label) => {
    if (!(await wakeChrome(label))) throw new Error(`could not reach "${label}"`);
    await page.click(`[aria-label="${label}"]`);
    await page.waitForTimeout(300);
  };

  await click("Show annotation tools");
  await click("Erase");
  const armed = await page.evaluate(() => {
    const b = document.querySelector('[aria-label="Erase"], [aria-label="Erase precisely"]');
    return b?.getAttribute("aria-pressed") === "true";
  });

  // Let the chrome auto-hide (3s) instead of tapping it away: with the Pencil writing, a tap on
  // the sheet is the navigator's business and would only bring the bars back. The top bar and the
  // filmstrip sit ON the grey bands, so the gesture cannot start until they are gone.
  await page.waitForTimeout(4200);

  /**
   * A point on the BARE SURFACE — the grey the fitted page leaves inside the scroll container.
   * That is where the reported gesture starts: no marks overlay under it, so the contact reaches
   * the reader's own pointer handler. Scanned rather than computed, because a band can still be
   * covered by chrome (the palette dock, a banner) and hitting that proves nothing.
   */
  const spot = await page.evaluate((finder) => {
    const scroller = new Function(`return (${finder})()`)();
    if (!scroller) return { error: "no scroller" };
    const axisH = scroller.scrollWidth > scroller.clientWidth + 10;
    const h = scroller.getBoundingClientRect();
    const pos = axisH ? scroller.scrollLeft : scroller.scrollTop;
    // The wrapper whose box overlaps the middle of the viewport = the page on screen.
    const mid = axisH ? h.x + h.width / 2 : h.y + h.height / 2;
    const w = [...document.querySelectorAll("[data-page]")].find((el) => {
      const r = el.getBoundingClientRect();
      return axisH ? r.x <= mid && r.right >= mid : r.y <= mid && r.bottom >= mid;
    });
    if (!w) return { error: "no page on screen" };
    const p = w.getBoundingClientRect();
    const tried = [];
    // Candidates along each band the page leaves, widest band first, and several offsets across
    // each one — the near edge of a band is the safest place to be clear of a docked control.
    const bands = [
      { side: "left", size: p.x - h.x, at: (f) => ({ x: h.x + (p.x - h.x) * f, y: p.y + p.height / 2 }) },
      { side: "right", size: h.right - p.right, at: (f) => ({ x: h.right - (h.right - p.right) * f, y: p.y + p.height / 2 }) },
      { side: "top", size: p.y - h.y, at: (f) => ({ x: p.x + p.width / 2, y: h.y + (p.y - h.y) * f }) },
      { side: "bottom", size: h.bottom - p.bottom, at: (f) => ({ x: p.x + p.width / 2, y: h.bottom - (h.bottom - p.bottom) * f }) },
    ]
      .filter((b) => b.size > 24)
      .sort((a, b) => b.size - a.size);
    for (const band of bands) {
      for (const f of [0.5, 0.7, 0.3, 0.85]) {
        const c = band.at(f);
        const at = document.elementFromPoint(c.x, c.y);
        const bad =
          !at ||
          !scroller.contains(at) ||
          at.closest("button") != null ||
          at.closest("svg") != null ||
          at.tagName === "CANVAS" ||
          at.tagName === "IMG";
        tried.push(`${band.side}@${f}=${at?.tagName ?? "none"}${bad ? "" : " OK"}`);
        if (bad) continue;
        return {
          axisH,
          pos,
          band: band.side,
          size: Math.round(band.size),
          x: Math.round(c.x),
          y: Math.round(c.y),
          hitTag: at.tagName,
          isScroller: at === scroller,
          page: Number(w.dataset.page),
          tried,
        };
      }
    }
    return { error: "no clear point on the bare surface", tried };
  }, scrollerJs.toString());

  /** One drag along the turn axis, as a stream of synthetic pointer events of `kind`. */
  const drag = async (kind, from) => {
    await page.evaluate(
      ({ kind, x, y, dx, dy, finder }) => {
        const target = document.elementFromPoint(x, y);
        if (!target) throw new Error("nothing at the drag point");
        const mk = (type, cx, cy, down) =>
          new PointerEvent(type, {
            pointerId: 7,
            pointerType: kind,
            isPrimary: true,
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: cx,
            clientY: cy,
            buttons: down ? 1 : 0,
            pressure: down ? 0.5 : 0,
            width: 1,
            height: 1,
          });
        target.dispatchEvent(mk("pointerdown", x, y, true));
        const STEPS = 12;
        for (let i = 1; i <= STEPS; i += 1) {
          target.dispatchEvent(mk("pointermove", x + (dx * i) / STEPS, y + (dy * i) / STEPS, true));
        }
        target.dispatchEvent(mk("pointerup", x + dx, y + dy, false));
        void finder;
      },
      { kind, x: from.x, y: from.y, dx: from.axisH ? -240 : 0, dy: from.axisH ? 0 : -600, finder: "" },
    );
    await page.waitForTimeout(900); // let the settle land
    return page.evaluate((finder) => {
      const s = new Function(`return (${finder})()`)();
      if (!s) return { pos: -1, label: null };
      const axisH = s.scrollWidth > s.clientWidth + 10;
      const bar = [...document.querySelectorAll("div")]
        .map((d) => d.textContent ?? "")
        .find((t) => /^\s*\d+(–\d+)?\s*\/\s*\d+\s*$/.test(t));
      return { pos: axisH ? s.scrollLeft : s.scrollTop, label: bar?.trim() ?? null };
    }, scrollerJs.toString());
  };

  const out = { engine: engine === chromium ? "chromium" : "webkit", anim: ANIM, armed, spot };
  if (!spot.error) {
    out.pen = await drag("pen", spot);
    // Control: the FINGER is the navigator in Pencil-only mode, so its swipe out here MUST still
    // turn the page. A fix that killed this would have broken the GoodNotes split instead.
    const before = out.pen.pos;
    out.finger = await drag("touch", spot);
    out.fingerMoved = Math.abs(out.finger.pos - before) > 8;
    out.penMoved = Math.abs(out.pen.pos - spot.pos) > 8;
  }
  out.errors = errs.slice(0, 4);
  console.log(JSON.stringify(out, null, 1));
  console.log(
    out.spot.error
      ? `INCONCLUSIVE — ${out.spot.error}`
      : `${out.penMoved ? "BUG: the armed Pencil TURNED THE PAGE" : "OK: the armed Pencil did not turn the page"}` +
          ` | finger still turns: ${out.fingerMoved ? "yes" : "NO — the split is broken"}`,
  );
  await browser.close();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
