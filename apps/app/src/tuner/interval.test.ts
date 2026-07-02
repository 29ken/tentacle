import { describe, expect, it } from "vitest";
import { intervalLabel, pureInterval } from "./interval.ts";

describe("pureInterval", () => {
  it("a 3:2 fifth reads pure; an equal-tempered fifth reads ~2¢ narrow", () => {
    const pure = pureInterval(440, 660)!;
    expect(pure.short).toBe("P5");
    expect(pure.cents).toBeCloseTo(0, 1);
    const et = pureInterval(440, 440 * 2 ** (7 / 12))!;
    expect(et.short).toBe("P5");
    expect(et.cents).toBeCloseTo(-1.96, 1); // ET fifths are slightly narrow of pure
  });

  it("an equal-tempered major third reads ~14¢ wide of just", () => {
    const iv = pureInterval(440, 440 * 2 ** (4 / 12))!;
    expect(iv.short).toBe("M3");
    expect(iv.cents).toBeCloseTo(13.69, 1);
  });

  it("folds whole octaves and normalizes P8 to P1 + oct", () => {
    const oct = pureInterval(220, 440)!;
    expect(oct).toMatchObject({ short: "P1", octaves: 1, below: false });
    expect(oct.cents).toBeCloseTo(0, 5);
    const twelfth = pureInterval(220, 660)!; // fifth + octave
    expect(twelfth).toMatchObject({ short: "P5", octaves: 1 });
  });

  it("flags playing below the drone and rejects unusable input", () => {
    const iv = pureInterval(660, 440)!;
    expect(iv).toMatchObject({ short: "P5", below: true });
    expect(pureInterval(0, 440)).toBeNull();
    expect(pureInterval(440, NaN)).toBeNull();
  });
});

describe("intervalLabel", () => {
  it("reads naturally", () => {
    expect(intervalLabel(pureInterval(440, 660)!)).toBe("P5 above");
    expect(intervalLabel(pureInterval(220, 440)!)).toBe("1 octave above");
    expect(intervalLabel(pureInterval(440, 440)!)).toBe("unison");
    expect(intervalLabel(pureInterval(220, 660)!)).toBe("P5 +1 oct above");
  });
});
