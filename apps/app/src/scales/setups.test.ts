import { describe, expect, it } from "vitest";
import { SCOPED_BASES } from "../state/accountScope.ts";
import {
  FAVORITES_KEY,
  LAST_KEY,
  isSaved,
  parseSetup,
  parseSetups,
  setupId,
  setupLabel,
  setupSummary,
  toggleSetup,
  useScaleSetups,
  type ScaleSetup,
  type SetupStorage,
} from "./setups.ts";

const base: ScaleSetup = {
  family: "scales",
  rootName: "G",
  typeId: "ionian",
  octaves: 3,
  startOctave: 3,
  direction: "updown",
  bpm: 63,
  instrumentId: "violin",
  expressive: true,
};

/** An in-memory Storage slice — this project has no jsdom. */
function memory(seed: Record<string, string> = {}): SetupStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

describe("parseSetup", () => {
  it("round-trips a stored setup", () => {
    expect(parseSetup(JSON.parse(JSON.stringify(base)))).toEqual({
      ...base,
      interval: undefined,
      shiftPattern: undefined,
      pedalMidi: null,
    });
  });

  it("rejects an unknown family rather than selecting nothing in the picker", () => {
    expect(parseSetup({ ...base, family: "quartertones" })).toBeNull();
  });

  it("rejects a root or type this build no longer has", () => {
    expect(parseSetup({ ...base, rootName: "H" })).toBeNull();
    expect(parseSetup({ ...base, typeId: "lydian-dominant-b9" })).toBeNull();
  });

  it("clamps out-of-range numbers instead of dropping the setup", () => {
    const s = parseSetup({ ...base, octaves: 99, bpm: 9000 });
    expect(s?.octaves).toBe(4);
    expect(s?.bpm).toBe(208);
  });

  it("is not fooled by junk", () => {
    expect(parseSetup(null)).toBeNull();
    expect(parseSetup("G major")).toBeNull();
    expect(parseSetups("not json")).toEqual([]);
    expect(parseSetups(JSON.stringify([base, { family: "nope" }]))).toHaveLength(1);
  });
});

describe("setupId", () => {
  it("ignores tempo, so nudging the slider does not unstar a favorite", () => {
    expect(setupId({ ...base, bpm: 120 })).toBe(setupId(base));
  });

  it("separates octaves, direction, register and grading", () => {
    expect(setupId({ ...base, octaves: 2 })).not.toBe(setupId(base));
    expect(setupId({ ...base, direction: "up" })).not.toBe(setupId(base));
    expect(setupId({ ...base, startOctave: 4 })).not.toBe(setupId(base));
    expect(setupId({ ...base, expressive: false })).not.toBe(setupId(base));
  });

  it("only counts a family-specific parameter for the family that uses it", () => {
    // A leftover interval from a previous double-stop session must not split a
    // scale into two different favorites.
    expect(setupId({ ...base, interval: "sixths" })).toBe(setupId(base));
    const ds: ScaleSetup = { ...base, family: "doubleStops" };
    expect(setupId({ ...ds, interval: "sixths" })).not.toBe(setupId({ ...ds, interval: "thirds" }));
  });
});

describe("toggleSetup", () => {
  it("adds, then removes the same exercise", () => {
    const one = toggleSetup([], base);
    expect(one).toHaveLength(1);
    expect(isSaved(one, base)).toBe(true);
    expect(toggleSetup(one, { ...base, bpm: 100 })).toHaveLength(0);
  });

  it("keeps distinct exercises side by side", () => {
    const list = toggleSetup(toggleSetup([], base), { ...base, rootName: "D" });
    expect(list).toHaveLength(2);
  });
});

describe("labels", () => {
  it("drops the type's parenthetical gloss so a chip stays one line", () => {
    expect(setupLabel(base)).toBe("G Major · 3 oct");
  });

  it("adds shape and tempo to the summary line", () => {
    expect(setupSummary(base)).toBe("G Major · 3 oct · up & down · 63 bpm");
  });

  it("carries the family-specific parameter into the name", () => {
    expect(setupLabel({ ...base, family: "doubleStops", interval: "sixths" })).toContain("6ths");
  });
});

describe("the store", () => {
  it("persists favorites under the shared key", () => {
    const store = memory();
    useScaleSetups.setState({ favorites: [] });
    useScaleSetups.getState().toggle(base, store);
    expect(parseSetups(store.data[FAVORITES_KEY])).toHaveLength(1);
    useScaleSetups.getState().toggle(base, store);
    expect(parseSetups(store.data[FAVORITES_KEY])).toHaveLength(0);
  });

  it("remembers the last setup, and skips the write when nothing changed", () => {
    const store = memory();
    useScaleSetups.setState({ last: null });
    useScaleSetups.getState().remember(base, store);
    expect(parseSetup(JSON.parse(store.data[LAST_KEY]))?.rootName).toBe("G");

    // Same exercise AND same tempo — no write.
    delete store.data[LAST_KEY];
    useScaleSetups.getState().remember({ ...base }, store);
    expect(store.data[LAST_KEY]).toBeUndefined();

    // A tempo change alone still gets remembered: it is part of the setup even
    // though it is not part of the identity.
    useScaleSetups.getState().remember({ ...base, bpm: 92 }, store);
    expect(parseSetup(JSON.parse(store.data[LAST_KEY]))?.bpm).toBe(92);
  });
});

describe("the pulse drill", () => {
  it("claims neither an octave span nor a direction — it has neither", () => {
    const p: ScaleSetup = { ...base, family: "pulse" };
    expect(setupLabel(p)).toBe("G open-string pulse");
    expect(setupSummary(p)).toBe("G open-string pulse · 63 bpm");
  });
});

describe("whose set-ups they are", () => {
  it("registers both keys as account-personal data", () => {
    // Starred set-ups and the last one used are the player's, not the iPad's; being
    // listed here is what scopes, purges and renames them with the account.
    expect(SCOPED_BASES).toContain(FAVORITES_KEY);
    expect(SCOPED_BASES).toContain(LAST_KEY);
  });
});
