import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { HeroStats } from "../milestones.ts";
import { MILESTONES } from "../milestones.ts";
import {
  GROWTH,
  STAGES,
  freckleCount,
  glowCharge,
  growthNotch,
  inkyScale,
  inkyStage,
  isResting,
  notchScale,
} from "./inkyStages.ts";
import { pendingCeremonies } from "./deepState.ts";

function stats(over: Partial<HeroStats>): HeroStats {
  return {
    streak: 0,
    bestStreak: 0,
    lifetimeMin: 0,
    todayMin: 0,
    weekMin: 0,
    runCount: 0,
    level: 1,
    ...over,
  };
}

describe("inky stages", () => {
  it("starts as an egg and hatches on any practice at all", () => {
    expect(inkyStage(stats({}))).toBe("egg");
    expect(inkyStage(stats({ lifetimeMin: 1 }))).toBe("inklet");
    expect(inkyStage(stats({ runCount: 1 }))).toBe("inklet"); // a graded take counts too
  });

  it("editions follow lifetime hours; deep is a colorway, not a size", () => {
    expect(inkyStage(stats({ lifetimeMin: 3 * 60 }))).toBe("settler");
    expect(inkyStage(stats({ lifetimeMin: 15 * 60 }))).toBe("juvenile");
    expect(inkyStage(stats({ lifetimeMin: 60 * 60 }))).toBe("grown");
    expect(inkyStage(stats({ lifetimeMin: 200 * 60 }))).toBe("deep");
    // deep is the glow colourway, not an edition of its own: it takes the last
    // small notch and then holds for ever
    const deep = inkyScale(stats({ lifetimeMin: 500 * 60 }));
    expect(deep).toBe(inkyScale(stats({ lifetimeMin: 5000 * 60 })));
    expect(deep).toBeLessThanOrEqual(inkyScale(stats({ lifetimeMin: 60 * 60 })) * 1.08 + 1e-9);
    // …and the art's ceiling is real — his arms reach the honorific pill by 1.11
    expect(deep).toBeLessThanOrEqual(1.08);
  });

  it("never shrinks him — growth is one-way across every threshold", () => {
    // passing 200h used to hand back the flat "deep" base and undo the 8% he
    // had already crept to, so a milestone made him visibly smaller
    let prev = 0;
    for (const h of [0.1, 1, 2.9, 3, 10, 14.9, 15, 30, 59.9, 60, 120, 199, 199.9, 200, 400, 1000]) {
      const s = inkyScale(stats({ lifetimeMin: h * 60 }));
      expect(s, `${h}h shrank`).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = s;
    }
  });

  it("grows in NOTCHES — never a pixel at a time", () => {
    // The whole point of the ladder: he is only ever standing on one of these
    // sizes. Hours between two notches change nothing, so growth is always an
    // event rather than a drift nobody notices.
    const sizes = new Set<number>();
    // runCount:1 so hour zero is a hatched Inklet rather than the egg, whose
    // shell is its own size and is not on the ladder
    for (let h = 0; h <= 260; h += 0.25) {
      sizes.add(inkyScale(stats({ lifetimeMin: h * 60, runCount: 1 })));
    }
    expect(sizes.size).toBe(GROWTH.length);
    expect(inkyScale(stats({ lifetimeMin: 3 * 60 }))).toBe(inkyScale(stats({ lifetimeMin: 6.9 * 60 })));
  });

  it("every notch is a jump you can see", () => {
    // +8% is the floor and it is only the last one; anything smaller is the
    // invisible creep this ladder replaced.
    for (let i = 1; i < GROWTH.length; i++) {
      const step = GROWTH[i].scale / GROWTH[i - 1].scale;
      expect(step, `${GROWTH[i - 1].hours}h → ${GROWTH[i].hours}h is invisible`).toBeGreaterThanOrEqual(1.08);
    }
    // and there are few enough of them that each one is an occasion
    expect(GROWTH.length).toBeLessThanOrEqual(10);
  });

  it("the stage floors are notches too, so an edition change IS a growth", () => {
    for (const st of STAGES) {
      if (st.id === "egg") continue;
      const at = stats({ lifetimeMin: st.hours * 60, runCount: 1 });
      expect(GROWTH[growthNotch(at)].hours, `${st.id} has no notch`).toBe(st.hours);
    }
  });

  it("notchScale clamps rather than drawing him at nothing", () => {
    // a ledger synced back from a build with a longer ladder must not blank him
    expect(notchScale(99)).toBe(GROWTH[GROWTH.length - 1].scale);
    expect(notchScale(-1)).toBeGreaterThan(0);
  });

  it("freckles cap and glow charges on today's minutes", () => {
    expect(freckleCount(stats({ streak: 40 }))).toBe(14);
    expect(glowCharge(stats({ todayMin: 0 }))).toBe(0);
    expect(glowCharge(stats({ todayMin: 45 }))).toBe(1);
  });

  it("rests only when lapsed with real history (never guilt on day one)", () => {
    expect(isResting(stats({}))).toBe(false); // brand-new: an egg, not a sleeper
    expect(isResting(stats({ lifetimeMin: 300, streak: 0 }))).toBe(true);
    expect(isResting(stats({ lifetimeMin: 300, streak: 0, todayMin: 5 }))).toBe(false);
  });
});

describe("ceremony queue", () => {
  it("only uncollected earned rungs are due; rarest plays first", () => {
    const s = stats({ lifetimeMin: 10 * 60, bestStreak: 7 }); // h1,h5,h10 + s3,s7 earned
    const all = pendingCeremonies(s, []);
    expect(all.map((m) => m.id)).toContain("h10");
    expect(all[0].id).toBe("h10"); // deepest rung of any ladder leads
    const rest = pendingCeremonies(s, ["h10", "h5"]);
    expect(rest.map((m) => m.id).sort()).toEqual(["h1", "s3", "s7"]);
  });

  it("everything collected → nothing pending (the adoption backfill case)", () => {
    const s = stats({ lifetimeMin: 1000 * 60, bestStreak: 200 });
    expect(pendingCeremonies(s, MILESTONES.map((m) => m.id))).toEqual([]);
  });
});

describe("how he is lit", () => {
  const css = readFileSync(new URL("../deep.css", import.meta.url), "utf8");

  it("the resting look and his cast shadow come from the dials, not literals", () => {
    // A hard-coded brightness()/black here is what put a shadow over him on the
    // daylit plate — the rules must read the per-plate dials instead.
    expect(css).toMatch(/\.inky\.is-resting \.inky-sprite \{\s*filter: var\(--inky-rest\)/);
    expect(css).toContain("rgba(var(--inky-cast), var(--inky-cast-a))");
    expect(css).not.toMatch(/filter: brightness\(0\.68\) saturate\(0\.85\)/);
  });

  it("the abyss default is unchanged: asleep down there he still dims", () => {
    expect(css).toMatch(/--inky-rest: brightness\(0\.68\) saturate\(0\.85\);/);
    expect(css).toMatch(/--inky-cast: 0, 0, 0;/);
    expect(css).toMatch(/--inky-cast-a: 0\.55;/);
  });

  it("the daylit hero HAZES — it never darkens him", () => {
    const day = css.match(
      /html\[data-skin="deep"\]:not\(\.dark\) \.inky-hero \{([\s\S]*?)\n\}/,
    );
    expect(day).not.toBeNull();
    const block = day![1].replace(/\/\*[\s\S]*?\*\//g, ""); // the note explains the mistake by name
    // opacity/saturate pull him back into bright water; brightness below 1 or a
    // black cast is the mistake this rule exists to prevent
    expect(block).toMatch(/--inky-rest:[^;]*opacity\(/);
    expect(block).not.toMatch(/brightness\(0/);
    expect(block).not.toMatch(/--inky-cast: 0, 0, 0/);
  });
});

describe("only the cosmetics scroll", () => {
  const deepCss = readFileSync(new URL("../deep.css", import.meta.url), "utf8");
  const skinsCss = readFileSync(new URL("../skins.css", import.meta.url), "utf8");

  /** The declaration block of the first rule whose selector contains `sel`. */
  function blockAfter(css: string, sel: string): string {
    const at = css.indexOf(sel);
    expect(at, `${sel} not found`).toBeGreaterThan(-1);
    const open = css.indexOf("{", at);
    return css.slice(open, css.indexOf("\n}", open));
  }

  it("no drag leaves the sheet for the den behind it", () => {
    // iOS drags position:fixed layers along when the document rubber-bands, so
    // travel that reaches the page under this sheet slides the sheet off its own
    // edges and the den shows through. Both ends have to be contained.
    expect(blockAfter(skinsCss, ".sk-collection {")).toMatch(/overscroll-behavior: contain/);
    expect(blockAfter(deepCss, 'html[data-skin="deep"] .ink-cust {')).toMatch(
      /overscroll-behavior: none/,
    );
    // The Hatchery is the same shape opened from the same document — a scroller
    // fixed over a scrolled page — and it is the app's headline reward moment.
    expect(blockAfter(deepCss, 'html[data-skin="deep"] .hx {')).toMatch(
      /overscroll-behavior: contain/,
    );
  });

  it("…and every full-screen sheet takes the document's scroll away as well", () => {
    // Containment stops the chain; the body lock stops the page underneath moving
    // at all. The global `body { overscroll-behavior: none }` was already in place
    // when this was last reported from a device, so only the two together hold.
    // Through the shared lock, never `body.style.overflow` by hand: these two are
    // independent booleans on the same screen, and a pair of hand-rolled
    // save/restores strands the document when they overlap (ui/bodyScrollLock,
    // whose own test holds the counting).
    for (const name of ["InkyCustomize", "Hatchery"]) {
      const src = readFileSync(new URL(`./${name}.tsx`, import.meta.url), "utf8");
      expect(src, `${name} never takes the document's scroll`).toMatch(/lockBodyScroll\(\)/);
      expect(src, `${name} sets body overflow itself`).not.toMatch(/body\.style\.overflow =/);
    }
  });

  it("no piece of the skin's art costs more than the art beside it", () => {
    // The light home banner shipped at 302 kB against its dark twin's 98 kB —
    // the same banner, the same screen, three times the bytes and ~6 MB of RGBA
    // once decoded, for a strip that is about 430 CSS px wide on the phone. A
    // ceiling here rather than a per-file number: every neighbour (den 87 kB,
    // ceremony 68 kB, 152 WebP sprites) is already well under it, so it only
    // ever fires on an export nobody looked at.
    const dir = fileURLToPath(new URL("./img", import.meta.url));
    const heavy = readdirSync(dir)
      .map((name) => [name, statSync(join(dir, name)).size] as const)
      .filter(([, size]) => size > 160_000)
      .map(([name, size]) => `${name} (${Math.round(size / 1024)} kB)`);
    expect(heavy).toEqual([]);
  });

  it("the scrim is viewport-fixed, so it cannot scroll off the sheet", () => {
    expect(blockAfter(deepCss, 'html[data-skin="deep"] .ink-cust::before {')).toMatch(
      /position: fixed/,
    );
  });

  it("on a screen tall enough the frame is pinned and the tiles are the scroller", () => {
    const gate = deepCss.match(/@media \(min-height: 640px\) \{([\s\S]*?)\n\}\n/);
    expect(gate, "the height-gated pin block is gone").not.toBeNull();
    const pinned = gate![1];
    // the sheet itself stops being a scroller...
    expect(pinned).toMatch(/\.ink-cust \{\s*overflow: hidden/);
    // ...and exactly one thing inside it becomes one
    expect(pinned).toMatch(/\.ink-parts \{[^}]*overflow-y: auto/);
  });
});

describe("the Hatchery sits above the den that opens it", () => {
  const deepCss = readFileSync(new URL("../deep.css", import.meta.url), "utf8");
  const skinsCss = readFileSync(new URL("../skins.css", import.meta.url), "utf8");

  /** The z-index of the first rule whose selector contains `sel`. */
  function zOf(css: string, sel: string): number {
    const at = css.indexOf(sel);
    expect(at, `${sel} not found`).toBeGreaterThan(-1);
    const m = /z-index:\s*(-?\d+)/.exec(css.slice(at, at + 900));
    expect(m, `no z-index near ${sel}`).not.toBeNull();
    return Number(m![1]);
  }

  it("outranks the den, the ceremony and the lift overlay", () => {
    // Both are portalled to <body> and .sk-collection is inset:0 with an opaque
    // background, so a Hatchery below it mounts correctly and is painted over
    // completely — which reads as "the Hatchery doesn't open to anything".
    const hx = zOf(deepCss, 'html[data-skin="deep"] .hx {');
    expect(hx).toBeGreaterThan(zOf(skinsCss, ".sk-collection {"));
    expect(hx).toBeGreaterThan(zOf(deepCss, 'html[data-skin="deep"] .cer {'));
    expect(hx).toBeGreaterThan(zOf(deepCss, 'html[data-skin="deep"] .den-lift {'));
  });
});
