import { describe, expect, it } from "vitest";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  DEFAULT_FACE,
  DEFAULT_LOOK,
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
    expect(DEFAULT_LOOK).toEqual({ ...DEFAULT_FACE, hat: null, cosmetic: null });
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
    expect(f).toEqual({ eyes: "wink", mouth: "grin", cheeks: "lume", hat: "crown", cosmetic: "lips" });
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
    for (const h of HAT_PARTS) {
      for (const l of faceLayers({ ...DEFAULT_LOOK, hat: h.id }, "pebble")) {
        expect(l.x - l.w / 2).toBeGreaterThan(0);
        expect(l.x + l.w / 2).toBeLessThan(1);
        expect(l.y).toBeGreaterThan(0);
        expect(l.y).toBeLessThan(1);
      }
    }
  });

  it("puts the eyes symmetrically about the face axis, for the blink to land on", () => {
    for (const way of COLOURWAYS) {
      const boxes = eyeBoxes(way);
      expect(boxes).toHaveLength(2);
      const [l, r] = boxes;
      expect(l.w).toBeCloseTo(r.w, 6);
      expect(l.y).toBeCloseTo(r.y, 6);
      // and the eye layers land on those same boxes
      const eyes = faceLayers(DEFAULT_LOOK, way).filter((x) => x.key.startsWith("eye-"));
      expect(eyes.map((e) => e.x)).toEqual([l.x, r.x]);
    }
  });

  it("gives every colourway its own faceless body, so colour survives a face", () => {
    const bases = COLOURWAYS.map((c) => facelessBase(c));
    expect(new Set(bases).size).toBe(COLOURWAYS.length);
    for (const b of bases) expect(b).toBeTruthy();
    // an unknown colourway still gets a body rather than nothing
    expect(facelessBase("chartreuse")).toBe(facelessBase("ink"));
  });

  it("places a face on EVERY colourway without a missing sprite", () => {
    for (const way of COLOURWAYS)
      expect(() => faceLayers({ ...DEFAULT_LOOK, hat: "crown", cosmetic: "glasses" }, way)).not.toThrow();
  });

  it("gives every option a distinct id and a name to show", () => {
    for (const list of [EYE_PARTS, MOUTH_PARTS, CHEEK_PARTS, HAT_PARTS, COSMETIC_PARTS]) {
      const ids = list.map((o) => o.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const o of list) expect(o.name.length).toBeGreaterThan(0);
    }
  });
});
