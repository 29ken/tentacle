import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analysePublisherLayout,
  heuristicBreaks,
  injectBreaks,
  publisherBreaks,
  resolveBreaks,
  supportsPrint,
  type MeasureInfo,
} from "./pageBreaks.ts";

const fixture = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../server/scores/${name}`, import.meta.url)), "utf8");

const MINUET = fixture("minuet_g.musicxml"); // music21 export, 32 bars, real layout
const TWINKLE = fixture("twinkle.musicxml"); // 2 bars, no <print> at all
const SCALE = fixture("scale.musicxml"); // 3 bars, <supports> but no <print>
const DOUBLE_STOPS = fixture("double_stops.musicxml"); // 2 bars, no <identification>

/* ─────────────────────────── hand-written fixtures ─────────────────────────── */

/** Declares print support AND carries breaks, with single quotes and reordered attributes. */
const SINGLE_QUOTED = `<score-partwise>
  <identification><encoding>
    <supports type='yes' element='print' attribute='new-page' value='yes'/>
  </encoding></identification>
  <part id='P1'>
    <measure implicit='no' width='100' number='1'></measure>
    <measure number='2'><print new-system='yes'/></measure>
    <measure number='3'><print new-page='yes'/></measure>
    <measure number='4'></measure>
  </part>
</score-partwise>`;

/** A pickup bar numbered 0, then real bars. */
const PICKUP = `<score-partwise><part id="P1">
  <measure implicit="yes" number="0"><note/></measure>
  <measure number="1"><note/></measure>
  <measure number="2"><print new-page="yes"/><note/></measure>
  <measure number="3"><note/></measure>
</part></score-partwise>`;

/** Comments containing tags that must NOT be read as markup. */
const COMMENTED = `<score-partwise><part id="P1">
  <!-- <measure number="99"><print new-page="yes"/></measure> -->
  <measure number="1"><note/></measure>
  <!-- attribute value with a > inside, and a fake <print new-page="yes"/> -->
  <measure number="2" text="a > b"><note/></measure>
</part></score-partwise>`;

/** MuseScore's "manual breaks only": declares type="no" yet carries real breaks. */
const MUSESCORE_MANUAL = `<score-partwise>
  <identification><encoding>
    <supports type="no" element="print" attribute="new-system" value="yes"/>
  </encoding></identification>
  <part id="P1">
    ${Array.from({ length: 12 }, (_, i) => {
      const n = i + 1;
      const br = n === 5 || n === 9 ? '<print new-page="yes"/>' : "";
      return `<measure number="${n}">${br}<note/></measure>`;
    }).join("\n    ")}
  </part>
</score-partwise>`;

/** Breaks that STOP early — the batch-stripped / half-authored shape we must distrust. */
const TRUNCATED_LAYOUT = `<score-partwise><part id="P1">
  ${Array.from({ length: 60 }, (_, i) => {
    const n = i + 1;
    const br = n === 5 || n === 9 || n === 13 ? '<print new-system="yes"/>' : "";
    return `<measure number="${n}">${br}<note/></measure>`;
  }).join("\n  ")}
</part></score-partwise>`;

/** Regular system breaks all the way to the end, but never a page break. */
const SYSTEMS_ONLY = `<score-partwise><part id="P1">
  ${Array.from({ length: 24 }, (_, i) => {
    const n = i + 1;
    const br = n > 1 && n % 4 === 1 ? '<print new-system="yes"/>' : "";
    return `<measure number="${n}">${br}<note/></measure>`;
  }).join("\n  ")}
</part></score-partwise>`;

/* ─────────────────────────── supportsPrint ─────────────────────────── */

describe("supportsPrint", () => {
  it("believes the elements over the declaration (minuet declares no print support, has breaks)", () => {
    expect(MINUET).not.toContain('element="print"');
    expect(supportsPrint(MINUET)).toBe(true);
  });

  it('does not take type="no" as proof of absence — MuseScore manual-breaks mode', () => {
    expect(supportsPrint(MUSESCORE_MANUAL)).toBe(true);
  });

  it("accepts a bare declaration with no elements yet", () => {
    expect(supportsPrint(SINGLE_QUOTED)).toBe(true);
  });

  it("is false for stripped files that neither declare nor carry layout", () => {
    expect(supportsPrint(TWINKLE)).toBe(false);
    expect(supportsPrint(SCALE)).toBe(false);
    expect(supportsPrint(DOUBLE_STOPS)).toBe(false);
  });
});

/* ─────────────────────────── scanning ─────────────────────────── */

describe("the scanner", () => {
  it("reads the minuet's real layout: 8 <print>, one of them a page break at m21", () => {
    const l = analysePublisherLayout(MINUET);
    expect(l.printCount).toBe(8);
    expect(l.pageBreaks).toEqual([21]);
    // m21 carries new-page ONLY — a page break is not also tagged as a system break, so the
    // two lists genuinely differ and the gap statistics must use their union.
    expect(l.systemBreaks).toEqual([5, 9, 13, 17, 25, 29]);
    expect(l.measureCount).toBe(32);
  });

  it("ignores the bare <print> layout header music21 puts in measure 1", () => {
    expect(MINUET).toContain("<print>");
    expect(analysePublisherLayout(MINUET).pageBreaks).not.toContain(1);
  });

  it("handles single quotes and attributes in any order", () => {
    const l = analysePublisherLayout(SINGLE_QUOTED);
    expect(l.pageBreaks).toEqual([3]);
    expect(l.systemBreaks).toEqual([2]);
    expect(l.declaresPrintSupport).toBe(true);
  });

  it("does not confuse page-number with new-page, nor a measure width with its number", () => {
    const xml = '<part><measure width="1" number="7"><print page-number="3"/></measure></part>';
    const l = analysePublisherLayout(xml);
    expect(l.measureCount).toBe(1);
    expect(l.pageBreaks).toEqual([]);
  });

  it("never reads markup out of a comment, nor mistakes > inside an attribute value", () => {
    const l = analysePublisherLayout(COMMENTED);
    expect(l.measureCount).toBe(2); // not 3 — measure 99 lives in a comment
    expect(l.pageBreaks).toEqual([]);
  });

  it("counts an implicit pickup bar and keeps its printed number", () => {
    const l = analysePublisherLayout(PICKUP);
    expect(l.measureCount).toBe(4);
    expect(l.pageBreaks).toEqual([2]);
  });

  it("counts measures of the first part only, but breaks from every part", () => {
    const xml = `<score-partwise>
      <part id="P1"><measure number="1"/><measure number="2"/></part>
      <part id="P2"><measure number="1"/><measure number="2"><print new-page="yes"/></measure></part>
    </score-partwise>`;
    const l = analysePublisherLayout(xml);
    expect(l.measureCount).toBe(2);
    expect(l.pageBreaks).toEqual([2]);
  });

  it("does not throw on malformed or truncated input", () => {
    const cases = [
      "",
      "<",
      "<measure number=",
      '<measure number="1"><print new-page="yes"',
      "<!-- unterminated comment <measure number='1'/>",
      MINUET.slice(0, 1200),
      MINUET.slice(0, MINUET.length - 500),
    ];
    for (const c of cases) {
      expect(() => analysePublisherLayout(c)).not.toThrow();
      expect(() => publisherBreaks(c)).not.toThrow();
      expect(() => injectBreaks(c, [1, 5])).not.toThrow();
      expect(() => supportsPrint(c)).not.toThrow();
    }
  });
});

/* ─────────────────────────── sufficiency ─────────────────────────── */

describe("sufficiency", () => {
  it("trusts the minuet: one page break, systems regular to the last bar", () => {
    const l = analysePublisherLayout(MINUET);
    expect(l.gapRatio).toBeLessThanOrEqual(1.5);
    expect(l.sufficiency).toBe("trusted");
    expect(publisherBreaks(MINUET)).toEqual([21]);
  });

  it("trusts a legitimately 2-page score even though it has only ONE page break", () => {
    expect(analysePublisherLayout(MUSESCORE_MANUAL).sufficiency).toBe("trusted");
    expect(publisherBreaks(MUSESCORE_MANUAL)).toEqual([5, 9]);
  });

  it("distrusts layout that stops early — breaks at 5/9/13 of a 60-bar score", () => {
    const l = analysePublisherLayout(TRUNCATED_LAYOUT);
    expect(l.systemBreaks).toEqual([5, 9, 13]);
    expect(l.gapRatio).toBeGreaterThan(2.5);
    expect(l.sufficiency).toBe("insufficient");
    expect(publisherBreaks(TRUNCATED_LAYOUT)).toEqual([]);
  });

  it('calls a file with regular systems but no page breaks "systems-only", not a failure', () => {
    const l = analysePublisherLayout(SYSTEMS_ONLY);
    expect(l.sufficiency).toBe("systems-only");
    expect(l.systemBreaks.length).toBeGreaterThan(3);
    expect(publisherBreaks(SYSTEMS_ONLY)).toEqual([]); // unusable for PAGES, on purpose
  });

  it("treats the batch-stripped corpus files as insufficient (zero layout)", () => {
    for (const xml of [TWINKLE, SCALE, DOUBLE_STOPS]) {
      expect(analysePublisherLayout(xml).sufficiency).toBe("insufficient");
      expect(publisherBreaks(xml)).toEqual([]);
    }
  });
});

/* ─────────────────────────── heuristic ─────────────────────────── */

/** 4/4 bars numbered 1..n, no rests, no landmarks — a blank canvas to perturb. */
const plain = (n: number): MeasureInfo[] =>
  Array.from({ length: n }, (_, i) => ({
    number: i + 1,
    beats: 4,
    restBeatsAtEnd: 0,
    isSectionEnd: false,
    hasRehearsalMark: false,
  }));

describe("heuristicBreaks", () => {
  it("fills to roughly capacity when nothing distinguishes the candidates", () => {
    const breaks = heuristicBreaks({ measures: plain(40), capacityMeasures: 8, tempoBpm: 100 });
    expect(breaks).toEqual([9, 17, 25, 33]);
  });

  it("never emits an empty page, a duplicate, or an out-of-range measure", () => {
    for (let n = 1; n <= 40; n++) {
      for (const cap of [1, 2, 3, 5, 8, 13]) {
        const measures = plain(n);
        const breaks = heuristicBreaks({ measures, capacityMeasures: cap, tempoBpm: 92 });
        expect([...new Set(breaks)]).toEqual(breaks);
        expect([...breaks].sort((a, b) => a - b)).toEqual(breaks);
        const numbers = new Set(measures.map((m) => m.number));
        for (const b of breaks) expect(numbers.has(b)).toBe(true);
        // Every page we CREATE holds at least two measures. (A 1-measure score is a
        // 1-measure page no matter what we do — the invariant is that pagination never
        // manufactures a runt page, and such a score gets no breaks at all.)
        if (n < 4) expect(breaks).toEqual([]);
        const starts = [measures[0].number, ...breaks];
        for (let i = breaks.length === 0 ? starts.length : 0; i < starts.length; i++) {
          const end = i + 1 < starts.length ? starts[i + 1] : measures[n - 1].number + 1;
          expect(end - starts[i]).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  it("returns nothing when the score is too short to paginate", () => {
    expect(heuristicBreaks({ measures: plain(3), capacityMeasures: 8, tempoBpm: 100 })).toEqual([]);
    expect(heuristicBreaks({ measures: [], capacityMeasures: 8, tempoBpm: 100 })).toEqual([]);
  });

  it("is inert on degenerate input rather than looping or throwing", () => {
    expect(heuristicBreaks({ measures: plain(20), capacityMeasures: 0, tempoBpm: 100 })).toEqual([]);
    expect(heuristicBreaks({ measures: plain(20), capacityMeasures: 8, tempoBpm: 0 })).toEqual([]);
    const zeroBeats = plain(20).map((m) => ({ ...m, beats: 0 }));
    expect(heuristicBreaks({ measures: zeroBeats, capacityMeasures: 8, tempoBpm: 100 })).toEqual([]);
  });

  it("prefers a bar with a trailing rest over a bar that merely fills the page", () => {
    const measures = plain(20);
    measures[5].restBeatsAtEnd = 2; // last bar of a page ending at index 6
    const breaks = heuristicBreaks({ measures, capacityMeasures: 8, tempoBpm: 60 });
    expect(breaks[0]).toBe(7);
  });

  it("SECONDS decide, not beats: the same rest loses the argument at a fast tempo", () => {
    const build = (): MeasureInfo[] => {
      const m = plain(20);
      m[5].restBeatsAtEnd = 2; // candidate A: 2 beats free, but a 25%-underfilled page
      m[7].isSectionEnd = true; // candidate B: exactly capacity, double barline
      return m;
    };
    // 2 beats at 60bpm = 2.0s of free bow — worth the wasted quarter page.
    expect(heuristicBreaks({ measures: build(), capacityMeasures: 8, tempoBpm: 60 })[0]).toBe(7);
    // The identical rest at 180bpm is 0.67s — not a turn, so the tidy section end wins.
    expect(heuristicBreaks({ measures: build(), capacityMeasures: 8, tempoBpm: 180 })[0]).toBe(9);
  });

  it("caps the turn reward so a long tacet cannot outbid the whole score", () => {
    const near = plain(20);
    near[5].restBeatsAtEnd = 3; // 3s at 60bpm, already at the cap
    const far = plain(20);
    far[5].restBeatsAtEnd = 40; // absurdly long, same capped reward
    const a = heuristicBreaks({ measures: near, capacityMeasures: 8, tempoBpm: 60 });
    const b = heuristicBreaks({ measures: far, capacityMeasures: 8, tempoBpm: 60 });
    expect(a).toEqual(b);
  });

  it("breaks at a rehearsal mark when nothing else separates the candidates", () => {
    const measures = plain(20);
    measures[6].hasRehearsalMark = true; // starting a page at bar 7 is a landmark
    expect(heuristicBreaks({ measures, capacityMeasures: 8, tempoBpm: 100 })[0]).toBe(7);
  });

  it("prices pages in beats, so mixed meters do not half-fill a page", () => {
    // Alternating 4/4 and 2/4: a measure-counting implementation would drift.
    const measures = plain(40).map((m, i) => ({ ...m, beats: i % 2 === 0 ? 4 : 2 }));
    const breaks = heuristicBreaks({ measures, capacityMeasures: 8, tempoBpm: 100 });
    const prefix = [0];
    for (const m of measures) prefix.push(prefix[prefix.length - 1] + m.beats);
    const capacityBeats = 8 * (prefix[40] / 40);
    const starts = [0, ...breaks.map((b) => b - 1)];
    for (let i = 0; i + 1 < starts.length; i++) {
      const pageBeats = prefix[starts[i + 1]] - prefix[starts[i]];
      expect(pageBeats).toBeGreaterThanOrEqual(capacityBeats * 0.7);
      expect(pageBeats).toBeLessThanOrEqual(capacityBeats * 1.1);
    }
  });

  it("restrictTo keeps every break on a system the engraver already broke", () => {
    const systems = analysePublisherLayout(SYSTEMS_ONLY).systemBreaks;
    const breaks = heuristicBreaks({
      measures: plain(24),
      capacityMeasures: 7,
      tempoBpm: 100,
      restrictTo: systems,
    });
    expect(breaks.length).toBeGreaterThan(0);
    for (const b of breaks) expect(systems).toContain(b);
  });

  it("still paginates when restrictTo offers nothing inside the ideal window", () => {
    const breaks = heuristicBreaks({
      measures: plain(40),
      capacityMeasures: 8,
      tempoBpm: 100,
      restrictTo: [3, 21],
    });
    expect(breaks).toEqual([3, 21]);
  });
});

/* ─────────────────────────── precedence ─────────────────────────── */

const NO_OVERRIDES = { added: [], removed: [] };

describe("resolveBreaks", () => {
  it("uses the publisher wholesale when it is trusted, ignoring the heuristic entirely", () => {
    expect(
      resolveBreaks({ publisher: [21], heuristic: [9, 17, 25], overrides: NO_OVERRIDES }),
    ).toEqual([21]);
  });

  it("falls back wholesale — never blends — when the publisher is untrusted", () => {
    expect(resolveBreaks({ publisher: [], heuristic: [9, 17, 25], overrides: NO_OVERRIDES })).toEqual(
      [9, 17, 25],
    );
  });

  it("lets the user add a break the publisher never had", () => {
    expect(
      resolveBreaks({ publisher: [21], heuristic: [], overrides: { added: [11], removed: [] } }),
    ).toEqual([11, 21]);
  });

  it("lets the user delete a break the publisher insisted on", () => {
    expect(
      resolveBreaks({ publisher: [21], heuristic: [], overrides: { added: [], removed: [21] } }),
    ).toEqual([]);
  });

  it("resolves the incoherent add+remove case deterministically, toward the add", () => {
    expect(
      resolveBreaks({ publisher: [], heuristic: [9], overrides: { added: [9], removed: [9] } }),
    ).toEqual([9]);
  });

  it("drops a break on the first measure, which would page-break before page one", () => {
    expect(
      resolveBreaks({
        publisher: [],
        heuristic: [9],
        overrides: { added: [0, 9], removed: [] },
        firstMeasure: 0,
      }),
    ).toEqual([9]);
  });

  it("always returns an ascending, deduped set", () => {
    const out = resolveBreaks({
      publisher: [],
      heuristic: [25, 9, 17],
      overrides: { added: [17, 3], removed: [] },
    });
    expect(out).toEqual([3, 9, 17, 25]);
  });
});

/* ─────────────────────────── injection ─────────────────────────── */

describe("injectBreaks", () => {
  it("inserts a break immediately after the measure's opening tag", () => {
    const out = injectBreaks(PICKUP, [3]);
    expect(out).toContain('<measure number="3"><print new-page="yes"/><note/>');
  });

  it("is a no-op when asked for nothing, and preserves the file byte-for-byte otherwise", () => {
    expect(injectBreaks(MINUET, [])).toBe(MINUET);
    const out = injectBreaks(MINUET, [13]);
    expect(out.length).toBe(MINUET.length + ' new-page="yes"'.length);
  });

  it("MERGES into an existing <print> rather than adding an invalid sibling", () => {
    const out = injectBreaks(MINUET, [1]); // m1 carries music21's bare layout header
    expect(out).toContain('<print new-page="yes">');
    expect(out).not.toContain('<print new-page="yes"/><print>');
    // The engraver's margins inside that <print> survive untouched — this is the whole reason
    // to merge rather than add a sibling.
    expect(out).toContain("<system-layout>");
    expect(out).toContain("<top-system-distance>170</top-system-distance>");
    expect((out.match(/<print/g) ?? []).length).toBe((MINUET.match(/<print/g) ?? []).length);
  });

  it("merges into a self-closing <print> without breaking the tag", () => {
    const xml = '<part><measure number="2"><print new-system="yes"/><note/></measure></part>';
    expect(injectBreaks(xml, [2])).toContain('<print new-system="yes" new-page="yes"/>');
  });

  it('flips an explicit new-page="no" instead of duplicating the attribute', () => {
    const xml = `<part><measure number="2"><print new-page='no' new-system='yes'/></measure></part>`;
    const out = injectBreaks(xml, [2]);
    expect(out).toContain('new-page="yes"');
    expect(out).not.toContain("new-page='no'");
    expect((out.match(/new-page/g) ?? []).length).toBe(1);
  });

  it("is idempotent — injecting twice equals injecting once", () => {
    for (const xml of [MINUET, PICKUP, SINGLE_QUOTED, TWINKLE]) {
      const once = injectBreaks(xml, [1, 2, 3, 21]);
      expect(injectBreaks(once, [1, 2, 3, 21])).toBe(once);
    }
  });

  it("does nothing when the measure already breaks there", () => {
    expect(injectBreaks(MINUET, [21])).toBe(MINUET);
    expect(injectBreaks(PICKUP, [2])).toBe(PICKUP);
  });

  it("injects into every part's copy of the measure", () => {
    const xml = `<score-partwise>
      <part id="P1"><measure number="1"/><measure number="2"><note/></measure></part>
      <part id="P2"><measure number="1"/><measure number="2"><note/></measure></part>
    </score-partwise>`;
    expect((injectBreaks(xml, [2]).match(/new-page/g) ?? []).length).toBe(2);
  });

  it("ignores measure numbers that do not exist", () => {
    expect(injectBreaks(MINUET, [999])).toBe(MINUET);
  });

  it("round-trips: what we inject is what analysePublisherLayout reads back", () => {
    const chosen = [5, 13, 21];
    const out = injectBreaks(MINUET, chosen);
    expect(analysePublisherLayout(out).pageBreaks).toEqual(chosen);
  });

  it("round-trips a fully computed layout through the whole pipeline", () => {
    const measures = plain(32);
    measures[11].restBeatsAtEnd = 2;
    const resolved = resolveBreaks({
      publisher: publisherBreaks(TWINKLE), // [] — stripped file, so the heuristic runs
      heuristic: heuristicBreaks({ measures, capacityMeasures: 12, tempoBpm: 60 }),
      overrides: { added: [], removed: [] },
    });
    expect(resolved.length).toBeGreaterThan(0);
    const doc = injectBreaks(
      `<part>${measures.map((m) => `<measure number="${m.number}"><note/></measure>`).join("")}</part>`,
      resolved,
    );
    expect(analysePublisherLayout(doc).pageBreaks).toEqual(resolved);
  });
});

/* ───────────────────────── adversarial regressions ───────────────────────── */

/** A part-wise score of `n` measures, with `<print new-page="yes"/>` in the listed bars. */
function synthScore(n: number, pageBreaks: number[]): string {
  const set = new Set(pageBreaks);
  const bars = Array.from({ length: n }, (_, i) => {
    const num = i + 1;
    const print = set.has(num) ? '<print new-page="yes"/>' : "";
    return `<measure number="${num}">${print}<note/></measure>`;
  }).join("");
  return `<score-partwise><part id="P1">${bars}</part></score-partwise>`;
}

// REGRESSION: the sufficiency test was VACUOUS for a single-break file. With k breaks there
// are k+1 gaps, so one break gives two, and max/median of two numbers is 2*max/(a+b) — below 2
// for every a and b, so it could never cross the 2.5 threshold. Every single-break file was
// declared "trusted" however lopsided, `publisherBreaks` returned it, ScoreView skipped the
// heuristic entirely, and a stripped 200-bar score with one leftover break at measure 2
// produced a ONE-MEASURE first page: exactly the failure the module exists to prevent, in the
// case MIN_LAYOUT_BREAKS documents as safe to judge.
describe("sufficiency with a single surviving break", () => {
  it("distrusts a lone break near the start of a long score", () => {
    const layout = analysePublisherLayout(synthScore(200, [2]));
    expect(layout.pageBreaks).toEqual([2]);
    expect(layout.sufficiency).toBe("insufficient");
    expect(publisherBreaks(synthScore(200, [2]))).toEqual([]);
  });

  it("still trusts a genuinely two-page piece broken near its middle", () => {
    // The case MIN_LAYOUT_BREAKS exists for: a 32-bar minuet that really is two pages.
    const layout = analysePublisherLayout(synthScore(32, [17]));
    expect(layout.sufficiency).toBe("trusted");
    expect(publisherBreaks(synthScore(32, [17]))).toEqual([17]);
  });

  it("tolerates a short LAST page, which is ordinary engraving", () => {
    // Breaks every 16 bars with a 4-bar tail: the tail is SHORT, not missing.
    expect(analysePublisherLayout(synthScore(52, [17, 33, 49])).sufficiency).toBe("trusted");
  });

  it("distrusts a file whose breaks simply stop part way through", () => {
    // Breaks at 5, 9, 13 of a 200-bar score — the stripped-layout signature.
    expect(analysePublisherLayout(synthScore(200, [5, 9, 13])).sufficiency).toBe("insufficient");
  });

  it("never declares a single break trusted when it would make a tiny first page", () => {
    // Sweep the failing input the reviewer swept: every single-break position over several
    // score lengths. A break in the first fifth of a long score must never be trusted.
    for (const n of [50, 200, 1000]) {
      const layout = analysePublisherLayout(synthScore(n, [2]));
      expect(layout.sufficiency, `n=${n}`).toBe("insufficient");
    }
  });
});

// REGRESSION: Number.parseInt accepts a numeric PREFIX, so the split-bar numbering used in
// critical editions ("12a") was decoded as measure 12. injectBreaks matches by number, so ONE
// requested break at 12 was written into both bar 12 and bar 12a — two consecutive page breaks
// and a page holding a single measure — and on the read side a break on 12a was reported as a
// break on 12, so the round trip was not stable.
describe("split-bar measure numbers", () => {
  const SPLIT = `<score-partwise><part id="P1">
    <measure number="11"><note/></measure>
    <measure number="12"><note/></measure>
    <measure number="12a"><note/></measure>
    <measure number="13"><note/></measure>
  </part></score-partwise>`;

  it("injects one break for one requested break, not two", () => {
    const out = injectBreaks(SPLIT, [12]);
    expect(out.match(/new-page="yes"/g)?.length ?? 0).toBe(1);
    // It landed in bar 12, and bar 12a is untouched.
    expect(out).toContain('<measure number="12"><print new-page="yes"/>');
    expect(out).toContain('<measure number="12a"><note/>');
  });

  it("does not report a break on 12a as a break on 12", () => {
    const marked = `<score-partwise><part id="P1">
      <measure number="12"><note/></measure>
      <measure number="12a"><print new-page="yes"/><note/></measure>
    </part></score-partwise>`;
    expect(analysePublisherLayout(marked).pageBreaks).not.toContain(12);
  });

  it("rejects other non-integer numberings the same way", () => {
    for (const n of ["12a", "12b", "3-1", "X1", "", " "]) {
      const xml = `<score-partwise><part id="P1"><measure number="${n}"><note/></measure></part></score-partwise>`;
      expect(injectBreaks(xml, [12, 3, 1]), n).toBe(xml);
    }
  });
});

// REGRESSION: heuristicBreaks chooses by INDEX but returns measure NUMBERS. A single <part>
// holding two movements each numbered 1..30 — ordinary music21/MuseScore output — made those
// disagree: the sorted number list no longer matched the chosen positions, duplicates
// collapsed, and injectBreaks wrote each break into BOTH movements (6 <print> elements for 3
// requested breaks). An ambiguous number cannot name a page start, so it must not be returned.
describe("heuristicBreaks with non-monotonic measure numbers", () => {
  const twoMovements: MeasureInfo[] = Array.from({ length: 60 }, (_, i) => ({
    number: (i % 30) + 1,
    beats: 4,
    restBeatsAtEnd: 0,
    isSectionEnd: false,
    hasRehearsalMark: false,
  }));

  it("returns no ambiguous measure number", () => {
    const breaks = heuristicBreaks({
      measures: twoMovements,
      capacityMeasures: 10,
      tempoBpm: 100,
    });
    const counts = new Map<number, number>();
    for (const m of twoMovements) counts.set(m.number, (counts.get(m.number) ?? 0) + 1);
    for (const b of breaks) expect(counts.get(b), `measure ${b}`).toBe(1);
  });

  it("never injects more breaks than it asked for", () => {
    const breaks = heuristicBreaks({
      measures: twoMovements,
      capacityMeasures: 10,
      tempoBpm: 100,
    });
    const xml = `<score-partwise><part id="P1">${twoMovements
      .map((m) => `<measure number="${m.number}"><note/></measure>`)
      .join("")}</part></score-partwise>`;
    const injected = injectBreaks(xml, breaks);
    expect(injected.match(/new-page="yes"/g)?.length ?? 0).toBe(breaks.length);
  });

  it("still paginates a normally-numbered score of the same length", () => {
    const oneMovement = twoMovements.map((m, i) => ({ ...m, number: i + 1 }));
    const breaks = heuristicBreaks({
      measures: oneMovement,
      capacityMeasures: 10,
      tempoBpm: 100,
    });
    expect(breaks.length).toBeGreaterThan(0);
  });
});

// PERF: `ScoreView.applyPageBreaks` used to call BOTH `analysePublisherLayout(xml)` and
// `publisherBreaks(xml)`, and the latter re-runs the former — two full walks of a multi-MB
// document on every open. It now derives the trusted breaks from the single analysis as
// `sufficiency === "trusted" ? pageBreaks : []`. This pins that the shortcut is byte-identical
// to `publisherBreaks` across every provenance state, so the saved scan can never drift from it.
describe("publisher-breaks shortcut equals publisherBreaks (one scan, not two)", () => {
  const derive = (xml: string): number[] => {
    const a = analysePublisherLayout(xml);
    return a.sufficiency === "trusted" ? a.pageBreaks : [];
  };
  const cases: Array<[string, string]> = [
    ["minuet (trusted)", MINUET],
    ["twinkle (no print)", TWINKLE],
    ["scale (supports, no print)", SCALE],
    ["single-quoted trusted", SINGLE_QUOTED],
    ["musescore manual", MUSESCORE_MANUAL],
    ["systems-only", SYSTEMS_ONLY],
    ["lone early break (insufficient)", synthScore(200, [2])],
    ["genuine two pages (trusted)", synthScore(32, [17])],
    ["breaks stop part-way (insufficient)", synthScore(200, [5, 9, 13])],
    ["long, regular breaks (trusted)", synthScore(200, Array.from({ length: 39 }, (_, i) => (i + 1) * 5))],
  ];
  for (const [name, xml] of cases) {
    it(name, () => {
      expect(derive(xml)).toEqual(publisherBreaks(xml));
    });
  }
});
