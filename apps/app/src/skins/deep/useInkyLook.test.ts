import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK, SIZE_MAX } from "./parts.ts";
import {
  COLORWAYS,
  EYE_BOXES,
  colorway,
  defaultLook,
  loadLook,
  mergeLook,
  normalizeLook,
  useInkyLook,
  type SavedLook,
} from "./useInkyLook.ts";

describe("your Inky", () => {
  it("starts as the vinyl was photographed, with his own face", () => {
    expect(useInkyLook.getState().colorway).toBe("ink");
    expect(colorway("ink").sprite).toBeTruthy();
  });

  it("every colourway is a real, distinct choice", () => {
    const ids = COLORWAYS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const swatches = COLORWAYS.map((c) => c.swatch);
    expect(new Set(swatches).size).toBe(swatches.length);
    for (const c of COLORWAYS) {
      expect(c.swatch).toMatch(/^#[0-9a-f]{6}$/);
      for (const shade of c.lid) expect(shade).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("gives every colourway its own lid, so a blink is never the wrong colour", () => {
    const lids = COLORWAYS.map((c) => c.lid.join());
    expect(new Set(lids).size).toBe(lids.length);
  });

  it("puts his eyes in one place for every colour", () => {
    // the nine renders come off one master, so a colour change must not move
    // them — a per-colourway table here would be a bug, not a feature
    const [l, r] = EYE_BOXES;
    expect(l.x).toBeLessThan(0.5);
    expect(r.x).toBeGreaterThan(0.5);
    for (const e of EYE_BOXES) {
      for (const v of [e.x, e.y, e.w, e.h]) expect(v).toBeGreaterThan(0);
      expect(e.x + e.w / 2).toBeLessThan(1);
      expect(e.y + e.h / 2).toBeLessThan(1);
    }
  });

  it("closes a lid on the eye it is meant to shut", () => {
    // Diffing each render against its faceless twin puts the painted eyes at
    // x 0.3633 / 0.6338, y 0.4219, ~0.152 × 0.154. This row had drifted with
    // the master and was closing low and wide of them.
    const [l, r] = EYE_BOXES;
    expect(l.x).toBeCloseTo(0.3633, 2);
    expect(r.x).toBeCloseTo(0.6338, 2);
    for (const e of EYE_BOXES) {
      expect(e.y).toBeCloseTo(0.4219, 2);
      // a lid that stops short of the white shows it, so it overhangs a hair
      expect(e.w).toBeGreaterThanOrEqual(0.152);
      expect(e.w).toBeLessThan(0.175);
      expect(e.h).toBeGreaterThanOrEqual(0.154);
      expect(e.h).toBeLessThan(0.18);
    }
  });

  it("keeps a valid choice when handed nonsense", () => {
    useInkyLook.getState().setColorway("lume");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("chartreuse");
    expect(useInkyLook.getState().colorway).toBe("lume");
    useInkyLook.getState().setColorway("ink"); // reset for other tests
  });

  it("falls back to the plain vinyl for an unknown colourway", () => {
    expect(colorway("nope").id).toBe("ink");
  });

  it("gives every colourway its own render", () => {
    const sprites = COLORWAYS.map((c) => c.sprite);
    expect(new Set(sprites).size).toBe(sprites.length);
  });
});

/**
 * The look follows the ACCOUNT, so the store has to say when it was chosen —
 * that stamp is the whole basis on which two devices agree (see mergeLook).
 */
describe("your Inky, across devices", () => {
  const reset = (): void => useInkyLook.getState().hydrate(defaultLook());

  it("wears a slot at the size the player dragged it to", () => {
    reset();
    useInkyLook.getState().setSize("hat", 1.3);
    expect(useInkyLook.getState().face.sizes.hat).toBe(1.3);
    // the other slots are untouched, and the drag is a choice like any other
    expect(useInkyLook.getState().face.sizes.eyes).toBe(1);
    expect(useInkyLook.getState().updatedAt).not.toBeNull();
    // out of range is pinned rather than obeyed, and junk leaves him alone
    useInkyLook.getState().setSize("hat", 99);
    expect(useInkyLook.getState().face.sizes.hat).toBe(SIZE_MAX);
    useInkyLook.getState().setSize("hat", Number.NaN);
    expect(useInkyLook.getState().face.sizes.hat).toBe(1);
    reset();
  });

  it("puts the dials back with the rest of the face", () => {
    reset();
    useInkyLook.getState().setSize("cheeks", 1.4);
    useInkyLook.getState().setPart("hat", "crown");
    useInkyLook.getState().resetFace();
    expect(useInkyLook.getState().face).toEqual(DEFAULT_LOOK);
    reset();
  });

  it("starts unstamped — nobody has dressed him yet", () => {
    reset();
    expect(useInkyLook.getState().updatedAt).toBeNull();
  });

  it("stamps every change the player makes", () => {
    reset();
    useInkyLook.getState().setColorway("lume");
    const first = useInkyLook.getState().updatedAt;
    expect(first).not.toBeNull();

    useInkyLook.getState().setPart("hat", "crown");
    expect(useInkyLook.getState().face.hat).toBe("crown");
    expect(useInkyLook.getState().updatedAt! >= first!).toBe(true);

    // taking the hat off is a choice too — it must not read as "never dressed"
    useInkyLook.getState().setPart("hat", null);
    expect(useInkyLook.getState().updatedAt).not.toBeNull();

    useInkyLook.getState().resetFace();
    expect(useInkyLook.getState().face).toEqual(DEFAULT_LOOK);
    expect(useInkyLook.getState().updatedAt).not.toBeNull();
    reset();
  });

  it("restores the account's look without re-stamping it", () => {
    // Restoring is not choosing. If sign-in bumped the stamp, this device would
    // suddenly hold the freshest look and beat a genuinely newer one elsewhere.
    reset();
    const fromAccount: SavedLook = {
      colorway: "rose",
      face: { ...DEFAULT_LOOK, eyes: "wink", mouth: "grin", cheeks: "blush", hat: "beanie" },
      updatedAt: "2026-08-01T10:00:00.000Z",
    };
    useInkyLook.getState().hydrate(fromAccount);
    expect(useInkyLook.getState().colorway).toBe("rose");
    expect(useInkyLook.getState().face.hat).toBe("beanie");
    expect(useInkyLook.getState().updatedAt).toBe("2026-08-01T10:00:00.000Z");
    reset();
  });

  it("won't render a look the account sends that we no longer ship", () => {
    reset();
    useInkyLook.getState().hydrate({
      colorway: "chartreuse",
      face: { eyes: "laser", mouth: "grin", cheeks: "blush", hat: "sombrero", cosmetic: null },
      updatedAt: "2026-08-01T10:00:00.000Z",
    } as unknown as SavedLook);
    const s = useInkyLook.getState();
    expect(s.colorway).toBe("ink"); // fell back
    expect(s.face.eyes).toBe("round"); // fell back
    expect(s.face.hat).toBeNull(); // a hat we don't have is no hat
    expect(s.face.mouth).toBe("grin"); // …but the parts we DO ship survive
    reset();
  });
});

describe("normalizeLook", () => {
  it("treats a look with no stamp as older than any dated one", () => {
    // Written on this device before looks synced: real, but of unknown age.
    expect(normalizeLook({ colorway: "kelp" }).updatedAt).toBe("1970-01-01T00:00:00.000Z");
    // Nothing saved at all is genuinely "never dressed".
    expect(normalizeLook(undefined).updatedAt).toBeNull();
    expect(normalizeLook(null).updatedAt).toBeNull();
    expect(normalizeLook("nope").updatedAt).toBeNull();
  });
});

/**
 * Upgrading must not cost anyone the Inky they already made. Their look sits
 * under the old bare key; their scope is empty; a plain read would hand them a
 * factory Inky and then sync THAT.
 */
describe("loadLook, adopting a look from before it synced", () => {
  const BARE = "tentacle.deep.look.v1";
  const MINE = "tentacle.deep.look.v1::u:ken";

  function memStorage(init: Record<string, string> = {}) {
    const m = new Map(Object.entries(init));
    return {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
      dump: () => Object.fromEntries(m),
    };
  }

  it("moves a signed-in player's existing look into their scope, once", () => {
    const s = memStorage({ [BARE]: JSON.stringify({ colorway: "coral", face: DEFAULT_LOOK }) });
    const got = loadLook(s, MINE, BARE);
    expect(got.colorway).toBe("coral");
    expect(got.updatedAt).toBe("1970-01-01T00:00:00.000Z"); // dated, so it syncs
    // …and it now lives in their scope, not loose where the next account reads.
    expect(s.dump()[MINE]).toBeTruthy();
    expect(s.dump()[BARE]).toBeUndefined();
  });

  it("never lets a second account inherit the first one's Inky", () => {
    const s = memStorage({ [BARE]: JSON.stringify({ colorway: "coral", face: DEFAULT_LOOK }) });
    loadLook(s, MINE, BARE); // ken signs in and adopts it
    const theirs = loadLook(s, "tentacle.deep.look.v1::u:sam", BARE);
    expect(theirs).toEqual(defaultLook()); // sam gets their own factory Inky
  });

  it("prefers the account's own look over anything left at the bare key", () => {
    const s = memStorage({
      [BARE]: JSON.stringify({ colorway: "coral", face: DEFAULT_LOOK }),
      [MINE]: JSON.stringify({ colorway: "kelp", face: DEFAULT_LOOK, updatedAt: "2026-08-02T10:00:00.000Z" }),
    });
    expect(loadLook(s, MINE, BARE).colorway).toBe("kelp");
    expect(s.dump()[BARE]).toBeTruthy(); // untouched — not ours to adopt or delete
  });

  it("reads the bare key as its own when signed out", () => {
    const s = memStorage({ [BARE]: JSON.stringify({ colorway: "rose", face: DEFAULT_LOOK }) });
    expect(loadLook(s, BARE, BARE).colorway).toBe("rose");
    expect(s.dump()[BARE]).toBeTruthy(); // nothing to move
  });

  it("survives an unreadable look rather than crashing the skin", () => {
    const s = memStorage({ [MINE]: "{not json" });
    expect(loadLook(s, MINE, BARE)).toEqual(defaultLook());
  });

  it("takes nothing from the bare key on a scope switch (legacyKey null)", () => {
    // Signing in used to run this pickup inside reload(), so the account got the
    // previous player's colourway and face — stamped LEGACY_STAMP, so it beat an
    // account that had never dressed Inky, and was then uploaded as theirs. Worse,
    // the bare key was DELETED, so the claim prompt that had not been raised yet
    // had nothing left to offer or refuse. Adoption belongs to absorbAnon.
    const s = memStorage({ [BARE]: JSON.stringify({ colorway: "coral", face: DEFAULT_LOOK }) });
    expect(loadLook(s, MINE, null)).toEqual(defaultLook());
    expect(s.dump()[BARE]).toBeTruthy(); // still there for the claim to decide on
    expect(s.dump()[MINE]).toBeUndefined();
  });
});

describe("mergeLook", () => {
  const at = (colorway: string, updatedAt: string | null): SavedLook => ({
    ...defaultLook(),
    colorway,
    updatedAt,
  });

  it("prefers a dressed Inky over an untouched one, either way round", () => {
    expect(mergeLook(at("coral", "2026-08-01T10:00:00.000Z"), at("ink", null)).colorway).toBe("coral");
    expect(mergeLook(at("ink", null), at("coral", "2026-08-01T10:00:00.000Z")).colorway).toBe("coral");
  });

  it("prefers the later choice", () => {
    const older = at("coral", "2026-08-01T10:00:00.000Z");
    const newer = at("kelp", "2026-08-02T10:00:00.000Z");
    expect(mergeLook(older, newer).colorway).toBe("kelp");
    expect(mergeLook(newer, older).colorway).toBe("kelp");
  });

  it("is symmetric and idempotent, so the two devices converge", () => {
    const a = at("coral", "2026-08-01T10:00:00.000Z");
    const b = at("kelp", "2026-08-02T10:00:00.000Z");
    expect(mergeLook(a, b)).toEqual(mergeLook(b, a));
    expect(mergeLook(mergeLook(a, b), a)).toEqual(mergeLook(a, b));
    expect(mergeLook(a, a)).toEqual(a);
  });
});
