/**
 * Inky's face, as parts.
 *
 * Ken's brief: build the face the way a game character creator does — pick
 * eyes, a mouth, cheeks, a hat and an extra — instead of choosing a whole
 * pre-drawn expression.
 *
 * The body a built face sits on is his own render with its painted face erased
 * (a harmonic fill over the features — the vinyl is a smooth gradient, so it
 * closes seamlessly). That matters three ways: every colourway keeps its real
 * photographed lighting, the silhouette never changes when you customise, and
 * the anchors below are measured on the very body the parts land on.
 *
 * Those anchors come from diffing a render against its faceless twin, which
 * isolates exactly what was painted — eyes, mouth, cheeks. There is ONE set of
 * them, not one per colourway: every colourway is now derived from a single
 * master render, so all nine share an identical alpha channel and therefore an
 * identical face. This used to be a nine-row table, because the renders were
 * nine separate generations of the same pose and his eyes landed ~7% further
 * apart on some of them than others.
 *
 * Nothing here is timed or randomised, and nothing costs money. What it costs
 * in GLIMMERS lives in glimmers.ts: the look he arrives in (round eyes, his own
 * smile, gold cheeks, no hat, no extra) is free and every other part is earned
 * by practising.
 */

/**
 * Sprites are globbed rather than imported one by one: there are 57 of them.
 * `?no-inline` matters — most parts are under Vite's 4KB inline limit, and
 * base64-ing them put 116KB of art into the JS bundle. As URLs they cost a few
 * bytes each and only the ones actually worn are ever fetched.
 */
const SPRITES = import.meta.glob("./img/pt-*.webp", {
  eager: true,
  import: "default",
  query: "?no-inline",
}) as Record<string, string>;

const BASES = import.meta.glob("./img/base-*.webp", {
  eager: true,
  import: "default",
  query: "?no-inline",
}) as Record<string, string>;

function sprite(name: string): string {
  const src = SPRITES[`./img/${name}.webp`];
  if (!src) throw new Error(`missing Inky part: ${name}`);
  return src;
}

export interface PartOption {
  id: string;
  name: string;
}

export const EYE_PARTS: PartOption[] = [
  { id: "round", name: "Round" },
  { id: "happy", name: "Happy" },
  { id: "sleepy", name: "Sleepy" },
  { id: "startled", name: "Startled" },
  { id: "cool", name: "Cool" },
  { id: "star", name: "Starry" },
  { id: "dot", name: "Dot" },
  { id: "wink", name: "Wink" },
  { id: "content", name: "Content" },
  { id: "shy", name: "Shy" },
  { id: "squint", name: "Squint" },
  { id: "dizzy", name: "Dizzy" },
  { id: "bright", name: "Bright" },
  { id: "teary", name: "Teary" },
  { id: "fierce", name: "Fierce" },
  { id: "pixel", name: "Pixel" },
  { id: "heart", name: "Heart" },
  { id: "moon", name: "Moon" },
  { id: "clef", name: "Clef" },
  { id: "goldleaf", name: "Gold Leaf" },
  { id: "prism", name: "Prism" },
  { id: "nacre", name: "Nacre" },
  { id: "lantern", name: "Lantern" },
  { id: "galaxy", name: "Galaxy" },
];

export const MOUTH_PARTS: PartOption[] = [
  { id: "smile", name: "Smile" },
  { id: "open", name: "Delighted" },
  { id: "oh", name: "Oh!" },
  { id: "neutral", name: "Straight" },
  { id: "grin", name: "Grin" },
  { id: "smirk", name: "Smirk" },
  { id: "tongue", name: "Tongue" },
  { id: "wavy", name: "Unsure" },
  { id: "cat", name: "Cat" },
  { id: "pout", name: "Pout" },
  { id: "frown", name: "Frown" },
  { id: "bite", name: "Bite" },
  { id: "gasp", name: "Gasp" },
  { id: "tooth", name: "Tooth" },
  { id: "laugh", name: "Laugh" },
  { id: "whistle", name: "Whistle" },
  { id: "kiss", name: "Kiss" },
  { id: "sing", name: "Sing" },
  { id: "fangs", name: "Fangs" },
  { id: "hum", name: "Hum" },
  { id: "chirp", name: "Chirp" },
  { id: "gleam", name: "Gleam" },
];

export const CHEEK_PARTS: PartOption[] = [
  { id: "gold", name: "Gold" },
  { id: "blush", name: "Blush" },
  { id: "freckles", name: "Freckles" },
  { id: "lume", name: "Lume" },
  { id: "sparkle", name: "Sparkle" },
  { id: "swirl", name: "Swirl" },
  { id: "bubbles", name: "Bubbles" },
  { id: "hearts", name: "Hearts" },
  { id: "stars", name: "Stars" },
  { id: "stripes", name: "Stripes" },
  { id: "teardrop", name: "Teardrop" },
  { id: "scales", name: "Scales" },
  { id: "spots", name: "Spots" },
  { id: "reef", name: "Reef" },
  { id: "notes", name: "Notes" },
  { id: "circuit", name: "Circuit" },
  { id: "pearl", name: "Pearl" },
  { id: "rune", name: "Rune" },
];

/**
 * Hats carry their own size and seat: a crown is wide and shallow, a party hat
 * tall, and headphones have to straddle the head rather than perch on it.
 *
 * RE-SEATED BY EYE, 2026-09-02. The old table sat almost every hat too small
 * and too high — measured or reasoned to TOUCH the dome, which is not the same
 * claim as reading WORN. Touching leaves a hat balanced on the crown tip like
 * a doll's prop (Ken: the bandana "sits on the forehead", the mushroom cap
 * doesn't fit his head). What actually reads as worn is coverage: the ones
 * that already looked right (ushanka, bucket, wig) were exactly the ones wide
 * enough to swallow the crown with their bottom edge LOW on the dome.
 *
 * So anything hug- or wrap-shaped (bandana, beanie, caps, helms) now seats at
 * y 0.30–0.365 at (or a shade over) the dome's width there, so the head goes
 * visibly INTO the hat; genuine perchers (party hat, flower, bow, halo,
 * metronome) keep sitting proud on purpose. The dome is 0.53 of the canvas
 * wide at y=0.23, 0.61 at y=0.31 and 0.64 at y=0.35, and his eyes top out at
 * y≈0.344 — a centre-heavy bottom edge below that starts eating the eyes,
 * which is what caps the hug seats.
 *
 * RE-CALIBRATED 2026-09-02 (second pass): every hat was then scored by pixel
 * overlap against the dome's alpha (crown coverage, side reach at the seat,
 * eye intrusion) and re-judged at full render size, which caught what the
 * contact sheet's thumbnails hid — the tophat, crown, captain, cap, propeller
 * and tricorn all wore visibly narrow at their seat.
 *
 * `cx` is the sprite fraction that lands on the face axis, default 0.5. It
 * exists because a hat's HEAD-CONTACT ink is not always centred in its file:
 * the santa's fur band sits at 0.42 of its sprite (the pom pulls the artwork
 * right), so centring the FILE wore the band 0.17 short on his right. The
 * shift is applied as a fraction of the drawn width, so the size dial scales
 * it with the art instead of re-uncentring it.
 *
 * SOME SPRITES ARE CUT OPEN, 2026-09-03 (Ken: "I can see the actual back side
 * of the hat"). Several hats were generated as EMPTY product shots — drawn
 * from an angle that shows the interior a head would fill. No seat number can
 * hide paint, so the visible interior is cut out of the sprite itself and his
 * own dome shows through the opening, which is what a worn hat looks like —
 * the metronome wore a saddle with its inner face cut away until the R4
 * regeneration replaced it. The picker tile keeps intact product art via
 * `pt-thumb-hat-*` where one exists.
 *
 * REGENERATED WORN-VIEW, 2026-09-04 (sheets R1–R2 of the Inky Cosmetics
 * Brief): bandana, mushroom, santa, bucket, jellyhat, knight, beret, tricorn,
 * mortarboard, anemone, chef and wizard are new art drawn AS WORN on a flat
 * green-screen mannequin dome with his measured 3:1 proportions, camera
 * dead-on, then chroma-keyed off the dome.
 *
 * THE DOME IS THE HEAD — it calibrates the seat, never the hat's own bounding
 * box (Ken: "bandana is not symmetrical, you can't just centre it"). In each
 * render cell the dome's left/right extents give its centre and width, so:
 * `cx` = where the dome's centre falls inside the cropped sprite (a knot, pom
 * or tassel drags the bbox sideways; the dome does not move), `w` = sprite
 * width × (his widest 0.666 / the sheet's dome width), and `bottom` maps the
 * sprite's ink bottom against the dome's flat base, taken as his widest line
 * y≈0.45. Only two seats then override the maths, both because his eyes must
 * stay clear: the knight's helm and the wizard's brim sit at 0.355 / 0.35.
 * Every one was then looked at alone at full size with the face axis drawn.
 * Sheet R3 (headphones, earmuffs, finhat, antlers) followed the same path;
 * the two side-worn pieces hide BOTH dome edges behind their cups, so, being
 * symmetric, their own centre stands in for the dome's. Sheet R4 (nautilus,
 * metronome, diver, wig) completed the set — every one of Ken's twenty is now
 * worn-view art calibrated off its dome. One cutter rule worth knowing came
 * from the diver: very dark pixels are hat whatever their hue, or its
 * dark-green porthole glass keys out as a see-through hole.
 *
 * `hy` squashes the drawn height (seat held still) for art drawn on a taller
 * head than his. THE R3/R4 MANNEQUIN WAS A TALL HEMISPHERE, not the 3:1 dome
 * the brief asked for, so every band or strap generated on it arcs higher
 * than his flat crown: worn at the brow, the arc floated a finger above his
 * head (Ken, 2026-09-05: headphones, earmuffs, fin, antlers, wig, metronome).
 * Those six wear a squash of 0.72–0.90 so the arc rests on the crown while
 * the ends stay put; headphones and earmuffs also seat lower, so the cups sit
 * at eye level where ears go. The rest of Ken's list (mushroom, santa,
 * tricorn, beret, nautilus) were simply a size too big or a hair too low —
 * rims on his eyes — and the halo now floats clear of the crown. Every one
 * of the twelve was re-checked on the REAL render (probeHatLook.mjs) with the
 * face axis, eye centres and brow drawn on.
 */
const HATS: Record<string, { name: string; w: number; bottom: number; cx?: number; hy?: number }> = {
  beanie: { name: "Beanie", w: 0.64, bottom: 0.345 },
  tophat: { name: "Top hat", w: 0.64, bottom: 0.315 },
  crown: { name: "Crown", w: 0.54, bottom: 0.28 },
  // the cups clamp his sides at eye level, so this one is wider than he is
  headphones: { name: "Headphones", w: 0.82, bottom: 0.5, hy: 0.82 },
  party: { name: "Party hat", w: 0.3, bottom: 0.26 },
  captain: { name: "Captain", w: 0.64, bottom: 0.315 },
  flower: { name: "Flower", w: 0.24, bottom: 0.255 },
  straw: { name: "Sun hat", w: 0.66, bottom: 0.3 },
  bandana: { name: "Bandana", w: 0.854, bottom: 0.452, cx: 0.42 },
  bow: { name: "Bow", w: 0.3, bottom: 0.245 },
  visor: { name: "Visor", w: 0.66, bottom: 0.34 },
  cap: { name: "Cap", w: 0.66, bottom: 0.335 },
  beret: { name: "Beret", w: 0.76, bottom: 0.33, cx: 0.515 },
  bucket: { name: "Bucket hat", w: 0.811, bottom: 0.359 },
  earmuffs: { name: "Earmuffs", w: 0.88, bottom: 0.5, hy: 0.8 },
  catears: { name: "Cat ears", w: 0.6, bottom: 0.3 },
  propeller: { name: "Propeller cap", w: 0.58, bottom: 0.32 },
  ushanka: { name: "Ushanka", w: 0.66, bottom: 0.33 },
  chef: { name: "Chef's hat", w: 0.765, bottom: 0.311, cx: 0.502 },
  finhat: { name: "Shark fin", w: 0.711, bottom: 0.352, cx: 0.499, hy: 0.72 },
  mushroom: { name: "Mushroom cap", w: 0.72, bottom: 0.345, cx: 0.499 },
  // brim raised off the calibrated 0.362 so it clears his eyes
  wizard: { name: "Wizard hat", w: 0.84, bottom: 0.35, cx: 0.49 },
  cowboy: { name: "Cowboy hat", w: 0.66, bottom: 0.315 },
  mortarboard: { name: "Mortarboard", w: 0.914, bottom: 0.419, cx: 0.468 },
  // the pom hangs below the band, so the ink bottom sits under the brow line
  santa: { name: "Santa hat", w: 0.86, bottom: 0.39, cx: 0.433 },
  tricorn: { name: "Tricorn", w: 0.84, bottom: 0.325, cx: 0.505 },
  antlers: { name: "Antlers", w: 0.906, bottom: 0.378, cx: 0.488, hy: 0.78 },
  laurel: { name: "Laurel", w: 0.62, bottom: 0.315 },
  // helm raised off the calibrated 0.444 so his eyes show under the chin
  knight: { name: "Knight's helm", w: 0.635, bottom: 0.355 },
  // the highest seat of all thirty-six: a halo hovers a clear finger above the
  // crown (Ken: shift it up); parts.test.ts still holds it to y > 0.12
  halo: { name: "Halo", w: 0.44, bottom: 0.16 },
  nautilus: { name: "Nautilus", w: 0.68, bottom: 0.352, cx: 0.498 },
  anemone: { name: "Anemone", w: 0.849, bottom: 0.33, cx: 0.506 },
  // the rolls fall to his cheeks, so the ink bottom sits well under the brow
  wig: { name: "Maestro wig", w: 0.793, bottom: 0.53, hy: 0.9 },
  // the bell rim seats at the brow; the tentacles trail well below it
  jellyhat: { name: "Jelly crown", w: 0.893, bottom: 0.477, cx: 0.496 },
  // the saddle hugs the crown, its ends at the brow
  metronome: { name: "Metronome", w: 0.64, bottom: 0.42, hy: 0.9 },
  diver: { name: "Diving helm", w: 0.685, bottom: 0.346, cx: 0.499 },
};

export const HAT_PARTS: PartOption[] = Object.entries(HATS).map(([id, h]) => ({ id, name: h.name }));
export const COSMETIC_PARTS: PartOption[] = [
  { id: "moustache", name: "Moustache" },
  { id: "lips", name: "Lipstick" },
  { id: "glasses", name: "Glasses" },
  { id: "eyepatch", name: "Eyepatch" },
];

/** The face he was drawn with — picking exactly this is "not customised". */
export const DEFAULT_FACE = { eyes: "round", mouth: "smile", cheeks: "gold" } as const;

/** The five things a look is built from. Not `keyof Face`: that would sweep in
 *  the sizes alongside the parts, and the two are set by different controls. */
export type PartSlot = "eyes" | "mouth" | "cheeks" | "hat" | "cosmetic";

export const PART_SLOTS: PartSlot[] = ["eyes", "mouth", "cheeks", "hat", "cosmetic"];

/**
 * How big each slot is worn, as a multiple of the calibrated fit.
 *
 * KEN'S DIAL (2026-08-24): the table below is measured off his own face and is
 * the size a part SHOULD be, but "should" is a matter of taste — a bigger hat
 * or smaller eyes is a look, not a bug. So every slot carries a multiplier the
 * player drags, and 1 is always the measured fit. Nothing here is bought: it
 * costs no glimmers to resize what you already own.
 */
export type Sizes = Record<PartSlot, number>;

export const SIZE_MIN = 0.6;
export const SIZE_MAX = 1.6;

export const DEFAULT_SIZES: Sizes = { eyes: 1, mouth: 1, cheeks: 1, hat: 1, cosmetic: 1 };

export interface Face {
  eyes: string;
  mouth: string;
  cheeks: string;
  hat: string | null;
  cosmetic: string | null;
  sizes: Sizes;
}

export const DEFAULT_LOOK: Face = {
  ...DEFAULT_FACE,
  hat: null,
  cosmetic: null,
  sizes: { ...DEFAULT_SIZES },
};

/** Where the painted features sit, as fractions of the 512² canvas. */
interface Anchors {
  /** Horizontal axis of the face — not always dead centre in the art. */
  mid: number;
  eyeDx: number;
  eyeY: number;
  eyeW: number;
  mouthX: number;
  mouthY: number;
  mouthW: number;
}

/**
 * RE-MEASURED 2026-08-24. These had drifted off the art: the master render was
 * re-derived (the colourway welding work) and this table was not re-derived
 * with it, so a built face wore eyes 17% too wide, 8px too low and 5px too far
 * apart — the whole reason customising him made him look like he was wearing
 * somebody else's face.
 *
 * They are not typed in by eye. Diffing each of the nine renders against its
 * faceless twin isolates the painted features, and all nine agree to a pixel:
 * eyes centred at x 0.3633 / 0.6338, y 0.4219, 0.152 wide; mouth 0.1836 wide at
 * (0.4971, 0.5410); cheeks at x 0.2722 / 0.7273, y 0.5166. The widths below are
 * then the width to draw the SPRITE at so its ink lands on that painted box —
 * fitted by maximising overlap, which is why they are a shade under the painted
 * numbers (the art carries a little soft edge the paint does not).
 */
const ANCHORS: Anchors = {
  mid: 0.499,
  eyeDx: 0.1357,
  eyeY: 0.4238,
  eyeW: 0.1461,
  mouthX: 0.498,
  mouthY: 0.542,
  mouthW: 0.1827,
};

/** The stylised eye art is a shade taller than it is wide (143×154 in the
 *  sprite). His own is square — it is a crop of the render, not a drawing. */
const EYE_ASPECT = 1.077;
const EYE_ASPECT_BY_ID: Record<string, number> = { round: 1 };

/**
 * HIS OWN PARTS ARE CUT FROM HIS OWN RENDER (2026-08-28).
 *
 * `round` eyes, the `smile` mouth and `gold` cheeks used to be separately
 * drawn sprites — a second, glossier rendering of the same features. Landing
 * them on the faceless base therefore changed his whole face the moment you
 * touched ANY slot: thicker eye rings, fatter cheeks, a specular highlight the
 * paint does not have. Worse, the size dial passing 100% flipped him back to
 * the photograph mid-drag, so his eyes snapped as your thumb went past.
 *
 * They are now the painted features themselves, unmixed out of the nine
 * renders. Every colourway is the same body under a different colour, so
 * photo_i = a·F + (1−a)·base_i is nine known backgrounds over one unknown
 * feature — a triangulation matte, solved per pixel by least squares. That
 * recovers the soft edge exactly, which a threshold cut-out cannot.
 *
 * The result composites back over any faceless base to within a mean of 4/765
 * of the original render, so the built default face IS the photograph and
 * nothing visibly changes when he is rebuilt.
 *
 * These carry their own widths because they are cut to the paint, which is a
 * few per cent wider than the drawings were fitted at. The other seven
 * expressions keep `ANCHORS.eyeW` and are untouched.
 */
const EYE_W_BY_ID: Record<string, number> = { round: 0.1602 };

/** The width his eyes are actually worn at, dial included. */
function eyeWidth(f: Face): number {
  return (EYE_W_BY_ID[f.eyes] ?? ANCHORS.eyeW) * sizeOf(f, "eyes");
}

/* The cheeks sit outside the eyes, as ratios of the eye itself so they travel
   with it. Measured off the master, where the gold dots are the only chroma
   on him and so isolate cleanly. */
const CHEEK_DX = 1.6735;
const CHEEK_DY = 0.0938;
const CHEEK_W = 0.6194;

/**
 * A part is drawn at the width that makes IT look right, not at one width per
 * category.
 *
 * A single width per category is only correct while every option in it has the
 * same proportions. The eyes do — they are one shape in eight expressions, so
 * they share ANCHORS.eyeW. The mouths emphatically do not: "Oh!" is a narrow
 * tall ring and "Straight" a wide flat bar, and drawing both at the smile's
 * width blew the first up into a doughnut that reached his eyes while leaving
 * the second stubby. The seed for these is his own smile's measured width
 * carried across by equal INK AREA — a mouth that is half as wide and twice as
 * tall reads as the same size mouth — then nudged by eye.
 */
const MOUTH_W: Record<string, number> = {
  smile: 0.1914, // cut from the render — his own
  open: 0.15,
  oh: 0.115,
  neutral: 0.21,
  grin: 0.168,
  smirk: 0.167,
  tongue: 0.162,
  wavy: 0.2,

  /* Seeded off the shipped art: each new mouth's drawn aspect placed against
     the eight above, which pair an aspect with a width that works. hum and
     chirp are then pulled IN from what that gives (0.158 and 0.151), because
     both carry ink at the top of their box and the mouth layer draws AFTER
     the eyes — at a smile's width their upper corner lands inside the right
     eye and paints over it. */
  cat: 0.196,
  pout: 0.16,
  frown: 0.195,
  bite: 0.209,
  gasp: 0.112,
  tooth: 0.156,
  laugh: 0.138,
  whistle: 0.117,
  kiss: 0.16,
  sing: 0.112,
  fangs: 0.16,
  hum: 0.14,
  chirp: 0.14,
  gleam: 0.155,
};

/** Same again for the cheeks, seeded off his own gold dot. Freckles get extra:
 *  a cluster needs room to read as more than one mark. */
const CHEEK_W_BY_ID: Record<string, number> = {
  gold: 0.0938, // cut from the render — his own
  blush: 0.09,
  freckles: 0.115,
  lume: 0.0905,
  sparkle: 0.085,
  swirl: 0.093,

  /* Same seeding as the mouths. A cluster (bubbles, stars, reef) gets a
     little more room than a single mark (pearl, teardrop), exactly as freckles
     already does above. */
  bubbles: 0.105,
  hearts: 0.1,
  stars: 0.105,
  stripes: 0.095,
  teardrop: 0.075,
  scales: 0.105,
  spots: 0.1,
  reef: 0.105,
  notes: 0.1,
  circuit: 0.095,
  pearl: 0.085,
  rune: 0.09,
};

/** His body with the painted face erased, ready to be given a new one. */
export function facelessBase(colorway: string): string {
  return BASES[`./img/base-${colorway}.webp`] ?? BASES["./img/base-ink.webp"];
}

/** One slot's size, safe against a look stored before sizes existed. */
export function sizeOf(f: Face, slot: PartSlot): number {
  return clampSize(f.sizes?.[slot]);
}

/** Out of range, missing or not a number all mean "the fit we measured". */
export function clampSize(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 1;
  return Math.min(SIZE_MAX, Math.max(SIZE_MIN, n));
}

/** Where the eyes land, so the blink can sit on them — at the size they are
 *  actually worn, or the lid would miss an eye the player has resized. */
export function eyeBoxes(f: Face = DEFAULT_LOOK): { x: number; y: number; w: number; h: number }[] {
  const a = ANCHORS;
  const w = eyeWidth(f);
  const h = w * (EYE_ASPECT_BY_ID[f.eyes] ?? EYE_ASPECT);
  return [
    { x: a.mid - a.eyeDx, y: a.eyeY, w, h },
    { x: a.mid + a.eyeDx, y: a.eyeY, w, h },
  ];
}

export interface PartLayer {
  key: string;
  src: string;
  /** Centre of the part, as a fraction of the canvas. */
  x: number;
  y: number;
  /** Width, as a fraction of the canvas — height follows the art's aspect. */
  w: number;
  /** "bottom" hangs the part off its lower edge, so hats sit ON the dome. */
  anchor: "center" | "bottom";
  /** Flattens art drawn on a taller head than his; the anchor point holds. */
  squashY?: number;
}

function has(list: PartOption[], id: string | null | undefined): boolean {
  return !!id && list.some((p) => p.id === id);
}

/** A look with every field checked — anything unrecognised falls back. */
export function resolveFace(raw: Partial<Face> | null | undefined): Face {
  const sizes = { ...DEFAULT_SIZES };
  // a look saved before the dial existed simply has no sizes, and every one of
  // them is read independently, so a single bad entry cannot flatten the rest
  for (const slot of PART_SLOTS) sizes[slot] = clampSize(raw?.sizes?.[slot]);
  return {
    eyes: has(EYE_PARTS, raw?.eyes) ? raw!.eyes! : DEFAULT_FACE.eyes,
    mouth: has(MOUTH_PARTS, raw?.mouth) ? raw!.mouth! : DEFAULT_FACE.mouth,
    cheeks: has(CHEEK_PARTS, raw?.cheeks) ? raw!.cheeks! : DEFAULT_FACE.cheeks,
    hat: has(HAT_PARTS, raw?.hat) ? raw!.hat! : null,
    cosmetic: has(COSMETIC_PARTS, raw?.cosmetic) ? raw!.cosmetic! : null,
    sizes,
  };
}

/**
 * Has the player actually changed anything? While the answer is no we keep
 * showing his own photograph — the real picture beats any rebuild of it.
 *
 * Resizing counts. A dial left at 1 is the photograph's own fit and changes
 * nothing, but the moment it moves the photograph can no longer show it, so he
 * has to be rebuilt to answer the drag.
 */
export function isCustomised(f: Face): boolean {
  return (
    f.eyes !== DEFAULT_FACE.eyes ||
    f.mouth !== DEFAULT_FACE.mouth ||
    f.cheeks !== DEFAULT_FACE.cheeks ||
    f.hat !== null ||
    f.cosmetic !== null ||
    PART_SLOTS.some((slot) => sizeOf(f, slot) !== 1)
  );
}

/** The width his mouth is actually being worn at, dial included. */
function mouthWidth(f: Face): number {
  return (MOUTH_W[f.mouth] ?? ANCHORS.mouthW) * sizeOf(f, "mouth");
}

/**
 * Extras are sized off the face they land on, so a part never hardcodes a size.
 *
 * RE-CALIBRATED 2026-09-02: sizing the FILE against the face is not the same
 * claim as sizing the FEATURE against the face, and the old numbers made
 * exactly that mistake. The functional geometry below is measured off the
 * sprites' alpha — the lens interiors are holes in the glasses' ink, and the
 * patch is the mass that survives eroding the strap away — so the maths can
 * put the lens ON the eye and the patch OVER it rather than merely putting
 * the file near the face:
 *
 * - glasses: lens centres at 0.2506 / 0.7455 of the file (separation 0.495,
 *   centres at 0.478 of its height). Sized so the drawn lens separation
 *   equals his eye separation, each lens (0.32 of the file) lands a shade
 *   wider than the eye it frames. The old width drew the lenses 21% too
 *   close and smaller than his eyes, which poked out around the rims.
 * - eyepatch: the patch mass is 0.504 of the file wide, centred at 0.6465
 *   (the strap runs off leftward). The old maths applied a healthy 1.6×
 *   factor to the FILE, which drew the patch itself smaller than the eye
 *   under it — the white showed all around.
 *
 * Lipstick is the one extra measured against another part rather than the face
 * — it has to cover whatever mouth is on, and the mouths are no longer all one
 * width, so a fixed size either failed to cover "Straight" or swallowed "Oh!".
 */
const GLASSES = { lensSep: 0.495, lensCy: 0.478, aspect: 0.408 };
const EYEPATCH = { patchW: 0.504, patchCx: 0.6465 };

function cosmeticLayer(id: string, a: Anchors, f: Face): PartLayer {
  const src = sprite(`pt-cos-${id}`);
  const k = sizeOf(f, "cosmetic");
  switch (id) {
    case "glasses": {
      const w = ((2 * a.eyeDx) / GLASSES.lensSep) * k;
      // the lenses sit a touch above the file's own centre line
      const y = a.eyeY + (0.5 - GLASSES.lensCy) * (w * GLASSES.aspect);
      return { key: "cosmetic", src, x: a.mid, y, w, anchor: "center" };
    }
    case "eyepatch": {
      const w = ((a.eyeW * 1.6) / EYEPATCH.patchW) * k;
      return { key: "cosmetic", src, x: a.mid + a.eyeDx + (0.5 - EYEPATCH.patchCx) * w, y: a.eyeY, w, anchor: "center" };
    }
    case "moustache":
      return { key: "cosmetic", src, x: a.mouthX, y: a.mouthY - 0.038, w: a.mouthW * 1.45 * k, anchor: "center" };
    default: // lipstick sits on the mouth, and is sized to cover it
      return { key: "cosmetic", src, x: a.mouthX, y: a.mouthY, w: mouthWidth(f) * 1.08 * k, anchor: "center" };
  }
}

/** The layers to draw over the faceless base, back to front. */
export function faceLayers(f: Face): PartLayer[] {
  const a = ANCHORS;
  const cheekW = (CHEEK_W_BY_ID[f.cheeks] ?? a.eyeW * CHEEK_W) * sizeOf(f, "cheeks");
  const eyeW = eyeWidth(f);
  const out: PartLayer[] = [
    {
      key: "cheek-l",
      src: sprite(`pt-cheek-${f.cheeks}-l`),
      x: a.mid - a.eyeDx * CHEEK_DX,
      y: a.eyeY + CHEEK_DY,
      w: cheekW,
      anchor: "center",
    },
    {
      key: "cheek-r",
      src: sprite(`pt-cheek-${f.cheeks}-r`),
      x: a.mid + a.eyeDx * CHEEK_DX,
      y: a.eyeY + CHEEK_DY,
      w: cheekW,
      anchor: "center",
    },
    { key: "eye-l", src: sprite(`pt-eye-${f.eyes}-l`), x: a.mid - a.eyeDx, y: a.eyeY, w: eyeW, anchor: "center" },
    { key: "eye-r", src: sprite(`pt-eye-${f.eyes}-r`), x: a.mid + a.eyeDx, y: a.eyeY, w: eyeW, anchor: "center" },
    {
      key: "mouth",
      src: sprite(`pt-mouth-${f.mouth}`),
      x: a.mouthX,
      y: a.mouthY,
      w: mouthWidth(f),
      anchor: "center",
    },
  ];
  if (f.cosmetic) out.push(cosmeticLayer(f.cosmetic, a, f));
  if (f.hat) {
    const h = HATS[f.hat];
    const w = h.w * sizeOf(f, "hat");
    // a resized hat keeps its seat and grows upward — it is hung off its brim.
    // `cx` puts the sprite's head-contact ink (not its file centre) on the face
    // axis; the shift rides the drawn width so the dial cannot re-uncentre it.
    out.push({
      key: "hat",
      src: sprite(`pt-hat-${f.hat}`),
      x: a.mid + (0.5 - (h.cx ?? 0.5)) * w,
      y: h.bottom,
      w,
      anchor: "bottom",
      ...(h.hy ? { squashY: h.hy } : {}),
    });
  }
  return out;
}

/**
 * One part on its own, for the picker's thumbnails.
 *
 * WHAT HE WEARS AND WHAT THE TILE SHOWS ARE DIFFERENT PICTURES (Ken,
 * 2026-08-28). His own three parts are cut out of his render, which is exactly
 * right on his face and wrong in a tile: a cut is only as big as the paint —
 * the gold dot is 48px — and it carries transparent padding, because it is
 * framed to sit centred on his anchor rather than to fill a square. A tile is
 * 46px CSS, which is 138 on a phone. The drawn art the cuts replaced is
 * bigger, cropped tight and cleaner, so the picker goes on showing that.
 *
 * A lookup rather than a table of ids: a nicer tile for any part is then just
 * a file to drop in, and everything without one falls back to what it wears.
 */
export function partThumb(kind: "eye" | "mouth" | "cheek" | "hat" | "cos", id: string): string {
  const name = kind === "eye" || kind === "cheek" ? `${kind}-${id}-l` : `${kind}-${id}`;
  return SPRITES[`./img/pt-thumb-${name}.webp`] ?? sprite(`pt-${name}`);
}
