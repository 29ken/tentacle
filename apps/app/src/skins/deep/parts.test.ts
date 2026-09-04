import { describe, expect, it } from "vitest";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  DEFAULT_FACE,
  DEFAULT_LOOK,
  DEFAULT_SIZES,
  PART_SLOTS,
  SIZE_MAX,
  SIZE_MIN,
  clampSize,
  eyeBoxes,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  faceLayers,
  isCustomised,
  partThumb,
  facelessBase,
  resolveFace,
} from "./parts.ts";

/** Every colourway id — each has its own body and its own anchors. */
const COLOURWAYS = ["ink", "abyss", "lume", "jelly", "coral", "sunset", "kelp", "rose", "pebble"];

describe("Inky's face, as parts", () => {
  it("has art behind every option it offers", () => {
    // sprite() throws on a missing file, so this catches a renamed or
    // forgotten cut-out at test time rather than as a blank face on device
    for (const o of EYE_PARTS) expect(partThumb("eye", o.id)).toBeTruthy();
    for (const o of MOUTH_PARTS) expect(partThumb("mouth", o.id)).toBeTruthy();
    for (const o of CHEEK_PARTS) expect(partThumb("cheek", o.id)).toBeTruthy();
    for (const o of HAT_PARTS) expect(partThumb("hat", o.id)).toBeTruthy();
    for (const o of COSMETIC_PARTS) expect(partThumb("cos", o.id)).toBeTruthy();
  });

  it("shows the drawn art in the tile for the parts that are cut from his render", () => {
    // What he WEARS and what the TILE shows are different pictures for his own
    // three. The cut is only as big as the paint and is padded to sit on his
    // anchor; a 46px tile wants the drawn art, which is bigger and tight.
    const worn = (key: string, f = DEFAULT_LOOK) => faceLayers(f).find((l) => l.key === key)!.src;
    expect(partThumb("eye", DEFAULT_FACE.eyes)).not.toBe(worn("eye-l"));
    expect(partThumb("mouth", DEFAULT_FACE.mouth)).not.toBe(worn("mouth"));
    expect(partThumb("cheek", DEFAULT_FACE.cheeks)).not.toBe(worn("cheek-l"));

    // everything else has one picture, and the tile must be it
    for (const e of EYE_PARTS.filter((o) => o.id !== DEFAULT_FACE.eyes))
      expect(partThumb("eye", e.id)).toBe(worn("eye-l", { ...DEFAULT_LOOK, eyes: e.id }));
    for (const m of MOUTH_PARTS.filter((o) => o.id !== DEFAULT_FACE.mouth))
      expect(partThumb("mouth", m.id)).toBe(worn("mouth", { ...DEFAULT_LOOK, mouth: m.id }));
    for (const c of CHEEK_PARTS.filter((o) => o.id !== DEFAULT_FACE.cheeks))
      expect(partThumb("cheek", c.id)).toBe(worn("cheek-l", { ...DEFAULT_LOOK, cheeks: c.id }));
  });

  it("draws every eye, mouth and cheek pair without a missing sprite", () => {
    for (const e of EYE_PARTS)
      for (const m of MOUTH_PARTS)
        expect(() => faceLayers({ ...DEFAULT_LOOK, eyes: e.id, mouth: m.id })).not.toThrow();
    for (const c of CHEEK_PARTS) expect(() => faceLayers({ ...DEFAULT_LOOK, cheeks: c.id })).not.toThrow();
    for (const h of HAT_PARTS) expect(() => faceLayers({ ...DEFAULT_LOOK, hat: h.id })).not.toThrow();
    for (const c of COSMETIC_PARTS)
      expect(() => faceLayers({ ...DEFAULT_LOOK, cosmetic: c.id })).not.toThrow();
  });

  it("starts as the face he was drawn with", () => {
    expect(DEFAULT_LOOK).toEqual({ ...DEFAULT_FACE, hat: null, cosmetic: null, sizes: DEFAULT_SIZES });
    expect(isCustomised(DEFAULT_LOOK)).toBe(false);
  });

  it("counts any change — including only a hat — as customised", () => {
    expect(isCustomised({ ...DEFAULT_LOOK, eyes: "star" })).toBe(true);
    expect(isCustomised({ ...DEFAULT_LOOK, mouth: "wavy" })).toBe(true);
    expect(isCustomised({ ...DEFAULT_LOOK, cheeks: "blush" })).toBe(true);
    expect(isCustomised({ ...DEFAULT_LOOK, hat: "crown" })).toBe(true);
    expect(isCustomised({ ...DEFAULT_LOOK, cosmetic: "glasses" })).toBe(true);
  });

  it("falls back rather than rendering nothing when handed junk", () => {
    expect(resolveFace({ eyes: "chartreuse", mouth: "", cheeks: "nope" })).toEqual(DEFAULT_LOOK);
    expect(resolveFace(null)).toEqual(DEFAULT_LOOK);
    expect(resolveFace(undefined)).toEqual(DEFAULT_LOOK);
    // a hat we no longer ship comes OFF rather than defaulting to some other hat
    expect(resolveFace({ hat: "sombrero" }).hat).toBeNull();
  });

  it("keeps what it recognises", () => {
    const f = resolveFace({ eyes: "wink", mouth: "grin", cheeks: "lume", hat: "crown", cosmetic: "lips" });
    expect(f).toEqual({
      eyes: "wink",
      mouth: "grin",
      cheeks: "lume",
      hat: "crown",
      cosmetic: "lips",
      sizes: DEFAULT_SIZES,
    });
  });

  it("stacks the layers so nothing hides the wrong thing", () => {
    const keys = faceLayers({ ...DEFAULT_LOOK, hat: "crown", cosmetic: "glasses" }).map((l) => l.key);
    // cheeks under the eyes, the extra over the face, the hat over everything
    expect(keys).toEqual(["cheek-l", "cheek-r", "eye-l", "eye-r", "mouth", "cosmetic", "hat"]);
  });

  it("hangs a hat off its lower edge, so any height still sits ON the dome", () => {
    const hat = faceLayers({ ...DEFAULT_LOOK, hat: "party" }).find((l) => l.key === "hat")!;
    expect(hat.anchor).toBe("bottom");
    for (const l of faceLayers(DEFAULT_LOOK)) expect(l.anchor).toBe("center");
  });

  it("places every layer inside the canvas horizontally", () => {
    // a hair of overhang is allowed: the santa's pom kisses the frame edge
    // once its band is centred on his axis, and nothing clips a part
    for (const h of HAT_PARTS) {
      for (const l of faceLayers({ ...DEFAULT_LOOK, hat: h.id })) {
        expect(l.x - l.w / 2).toBeGreaterThan(-0.02);
        expect(l.x + l.w / 2).toBeLessThan(1.02);
        expect(l.y).toBeGreaterThan(0);
        expect(l.y).toBeLessThan(1);
      }
    }
  });

  it("puts the eyes symmetrically about the face axis, for the blink to land on", () => {
    const boxes = eyeBoxes();
    expect(boxes).toHaveLength(2);
    const [l, r] = boxes;
    expect(l.w).toBeCloseTo(r.w, 6);
    expect(l.y).toBeCloseTo(r.y, 6);
    // and the eye layers land on those same boxes
    const eyes = faceLayers(DEFAULT_LOOK).filter((x) => x.key.startsWith("eye-"));
    expect(eyes.map((e) => e.x)).toEqual([l.x, r.x]);
  });

  it("gives every colourway its own faceless body, so colour survives a face", () => {
    const bases = COLOURWAYS.map((c) => facelessBase(c));
    expect(new Set(bases).size).toBe(COLOURWAYS.length);
    for (const b of bases) expect(b).toBeTruthy();
    // an unknown colourway still gets a body rather than nothing
    expect(facelessBase("chartreuse")).toBe(facelessBase("ink"));
  });

  it("builds a face without a missing sprite", () => {
    expect(() => faceLayers({ ...DEFAULT_LOOK, hat: "crown", cosmetic: "glasses" })).not.toThrow();
  });

  it("gives every option a distinct id and a name to show", () => {
    for (const list of [EYE_PARTS, MOUTH_PARTS, CHEEK_PARTS, HAT_PARTS, COSMETIC_PARTS]) {
      const ids = list.map((o) => o.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const o of list) expect(o.name.length).toBeGreaterThan(0);
    }
  });
});

/**
 * The built face against the painted one.
 *
 * THE BUG (2026-08-24): customising him made him look like he was wearing
 * somebody else's face — the anchors had drifted off the re-derived master and
 * nothing noticed, because nothing here compared them to the art.
 *
 * These numbers are not opinions. Diffing each of the nine colourway renders
 * against its faceless twin isolates exactly what was painted on, and all nine
 * agree: eyes centred at x 0.3633 / 0.6338, y 0.4219, ~0.152 wide; mouth 0.1836
 * wide at (0.4971, 0.5410); cheeks at x 0.2722 / 0.7273, y 0.5166. A rebuild
 * that lands on those is his own face; one that does not is the bug, whatever
 * it looks like on the day it is typed in.
 */
describe("a built face lands on the face he was painted with", () => {
  const layer = (f = DEFAULT_LOOK) => {
    const ls = faceLayers(f);
    return (key: string) => ls.find((l) => l.key === key)!;
  };

  it("puts the eyes where the paint is, at the size the paint is", () => {
    const at = layer();
    expect(at("eye-l").x).toBeCloseTo(0.3633, 2);
    expect(at("eye-r").x).toBeCloseTo(0.6338, 2);
    for (const k of ["eye-l", "eye-r"]) {
      expect(at(k).y).toBeCloseTo(0.4219, 2);
      // his own eyes ARE the paint, cut out of the render, so the box he is
      // drawn in holds the painted eye plus the soft edge that came with it
      expect(at(k).w).toBeGreaterThan(0.152);
      expect(at(k).w).toBeLessThan(0.17);
    }
  });

  it("draws a stylised expression a hair under the painted box", () => {
    // the other seven are separate DRAWINGS, and drawings carry a soft edge the
    // paint does not — they are fitted just inside the eye they replace
    for (const e of EYE_PARTS.filter((p) => p.id !== DEFAULT_FACE.eyes)) {
      const w = layer({ ...DEFAULT_LOOK, eyes: e.id })("eye-l").w;
      expect(w).toBeGreaterThan(0.14);
      expect(w).toBeLessThan(0.153);
    }
  });

  it("puts the mouth and the cheeks where the paint is", () => {
    const at = layer();
    expect(at("mouth").x).toBeCloseTo(0.4971, 2);
    expect(at("mouth").y).toBeCloseTo(0.541, 2);
    expect(at("cheek-l").x).toBeCloseTo(0.2722, 2);
    expect(at("cheek-r").x).toBeCloseTo(0.7273, 2);
    for (const k of ["cheek-l", "cheek-r"]) expect(at(k).y).toBeCloseTo(0.5166, 2);
    // his own smile and gold dots are cut from the render too, so they bracket
    // the paint from outside rather than sitting inside it
    expect(at("mouth").w).toBeGreaterThan(0.1836);
    expect(at("mouth").w).toBeLessThan(0.21);
    for (const k of ["cheek-l", "cheek-r"]) {
      expect(at(k).w).toBeGreaterThan(0.0859);
      expect(at(k).w).toBeLessThan(0.105);
    }
  });

  it("sizes each mouth for its own art, not for the smile's width", () => {
    // ONE width per category is only right while the category is one shape.
    // "Oh!" is a narrow tall ring and "Straight" a wide flat bar: drawn at the
    // smile's width the first became a doughnut that reached his eyes.
    const w = (id: string) => layer({ ...DEFAULT_LOOK, mouth: id })("mouth").w;
    expect(w("oh")).toBeLessThan(w("smile") * 0.75);
    expect(w("neutral")).toBeGreaterThan(w("smile"));
    // and no mouth is ever wider than his head or thinner than a hair
    for (const m of MOUTH_PARTS) {
      expect(w(m.id)).toBeGreaterThan(0.08);
      expect(w(m.id)).toBeLessThan(0.3);
    }
  });

  it("keeps lipstick big enough to cover whatever mouth is on", () => {
    for (const m of MOUTH_PARTS) {
      const at = layer({ ...DEFAULT_LOOK, mouth: m.id, cosmetic: "lips" });
      expect(at("cosmetic").w).toBeGreaterThanOrEqual(at("mouth").w);
      expect(at("cosmetic").x).toBeCloseTo(at("mouth").x, 6);
    }
  });

  it("seats every hat on the dome rather than perching it above", () => {
    // his silhouette is ~0.52 of the canvas wide at y 0.23 and ~0.61 at y 0.31,
    // so a hat seated down there needs a brim in that neighbourhood — the old
    // table's 0.21–0.5 left them all balanced on top like props. Worn-view art
    // can carry ink that hangs BELOW the opening (santa's pom, the jelly
    // crown's tentacles), so the lower bound is the mouth, not the brow — and
    // the halo hovers a clear finger above the crown, so the upper bound sits
    // just above the head rather than on it.
    for (const h of HAT_PARTS) {
      const hat = layer({ ...DEFAULT_LOOK, hat: h.id })("hat");
      expect(hat.anchor).toBe("bottom");
      expect(hat.y).toBeGreaterThan(0.12);
      expect(hat.y).toBeLessThan(0.6);
    }
  });
});

/**
 * KEN'S DIAL: the sizes above are measured, but "right" is a matter of taste,
 * so every slot is draggable and 1 is always the measured fit.
 */
describe("wearing a slot bigger or smaller", () => {
  it("treats junk, gaps and out-of-range as the fit we measured", () => {
    expect(clampSize(undefined)).toBe(1);
    expect(clampSize("big")).toBe(1);
    expect(clampSize(Number.NaN)).toBe(1);
    expect(clampSize(Infinity)).toBe(1);
    expect(clampSize(99)).toBe(SIZE_MAX);
    expect(clampSize(0)).toBe(SIZE_MIN);
    expect(clampSize(1.25)).toBe(1.25);
  });

  it("fills in sizes for a look saved before the dial existed", () => {
    expect(resolveFace({ eyes: "star" }).sizes).toEqual(DEFAULT_SIZES);
    // one bad entry cannot flatten the rest — they are read independently
    const f = resolveFace({ sizes: { eyes: 9, mouth: 1.2 } as never });
    expect(f.sizes.eyes).toBe(SIZE_MAX);
    expect(f.sizes.mouth).toBe(1.2);
    expect(f.sizes.hat).toBe(1);
  });

  it("scales the slot it names and leaves the others alone", () => {
    const big = { ...DEFAULT_LOOK, sizes: { ...DEFAULT_SIZES, eyes: 1.5 } };
    const at = (f: typeof DEFAULT_LOOK, k: string) => faceLayers(f).find((l) => l.key === k)!;
    expect(at(big, "eye-l").w).toBeCloseTo(at(DEFAULT_LOOK, "eye-l").w * 1.5, 6);
    expect(at(big, "mouth").w).toBeCloseTo(at(DEFAULT_LOOK, "mouth").w, 6);
    // resized or not, an eye stays on its own axis — only its size moved
    expect(at(big, "eye-l").x).toBeCloseTo(at(DEFAULT_LOOK, "eye-l").x, 6);
  });

  it("takes the blink with the eyes, so a lid never misses a resized eye", () => {
    const big = { ...DEFAULT_LOOK, sizes: { ...DEFAULT_SIZES, eyes: 1.4 } };
    const [l] = eyeBoxes(big);
    const eye = faceLayers(big).find((x) => x.key === "eye-l")!;
    expect(l.w).toBeCloseTo(eye.w, 6);
    expect(l.x).toBeCloseTo(eye.x, 6);
  });

  it("keeps a resized hat on its seat, growing upward off the brim", () => {
    const seat = (k: number) =>
      faceLayers({ ...DEFAULT_LOOK, hat: "tophat", sizes: { ...DEFAULT_SIZES, hat: k } }).find(
        (l) => l.key === "hat",
      )!;
    expect(seat(1.5).y).toBeCloseTo(seat(1).y, 6);
    expect(seat(1.5).w).toBeCloseTo(seat(1).w * 1.5, 6);
  });

  it("squashes only the band-and-strap hats drawn on the too-round mannequin", () => {
    // squashY exists for art drawn on a taller head than his: the R3/R4
    // mannequin was a hemisphere, so every arc generated on it floats above
    // his flat crown unless flattened. Anything else carrying it is a slip.
    const arcs = new Set(["headphones", "earmuffs", "finhat", "antlers", "wig", "metronome"]);
    for (const h of HAT_PARTS) {
      const hat = faceLayers({ ...DEFAULT_LOOK, hat: h.id }).find((l) => l.key === "hat")!;
      if (arcs.has(h.id)) {
        expect(hat.squashY).toBeGreaterThan(0.6);
        expect(hat.squashY).toBeLessThan(1);
      } else {
        expect(hat.squashY).toBeUndefined();
      }
    }
  });

  it("scales an off-centre hat's shift with the dial, so the band stays put", () => {
    // the anemone's head-contact ink is right of its file centre, so it wears
    // a cx shift — which must ride the drawn width: an absolute nudge would
    // re-uncentre the band as the dial moves
    const seat = (k: number) =>
      faceLayers({ ...DEFAULT_LOOK, hat: "anemone", sizes: { ...DEFAULT_SIZES, hat: k } }).find(
        (l) => l.key === "hat",
      )!;
    const [one, big] = [seat(1), seat(1.5)];
    expect(one.x).toBeLessThan(0.499); // shifted left of the axis at all
    expect((big.x - 0.499) / big.w).toBeCloseTo((one.x - 0.499) / one.w, 6);
  });

  it("counts a moved dial as customised — the photograph cannot show it", () => {
    for (const slot of PART_SLOTS) {
      expect(isCustomised({ ...DEFAULT_LOOK, sizes: { ...DEFAULT_SIZES, [slot]: 1.2 } })).toBe(true);
    }
    expect(isCustomised({ ...DEFAULT_LOOK, sizes: { ...DEFAULT_SIZES } })).toBe(false);
  });
});
