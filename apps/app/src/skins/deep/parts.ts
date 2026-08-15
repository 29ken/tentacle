/**
 * Inky's face, as parts.
 *
 * Ken's brief: build the face the way a game character creator does — pick
 * eyes, a mouth, cheeks, a hat and an extra — instead of choosing a whole
 * pre-drawn expression.
 *
 * The body a built face sits on is Ken's OWN render with its painted face
 * erased (a diffusion fill over the features — the vinyl is a smooth gradient,
 * so it closes seamlessly). That matters three ways: every colourway keeps its
 * real photographed lighting, the silhouette never changes when you customise,
 * and the anchors below are measured on the very body the parts land on.
 *
 * Those anchors come from diffing each render against its faceless twin, which
 * isolates exactly what was painted — eyes, mouth, cheeks — regardless of body
 * colour. Hence a table per colourway: the renders are the same pose but not
 * pixel-identical, and his eyes sit ~7% further apart on the coloured ones.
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
];

export const CHEEK_PARTS: PartOption[] = [
  { id: "gold", name: "Gold" },
  { id: "blush", name: "Blush" },
  { id: "freckles", name: "Freckles" },
  { id: "lume", name: "Lume" },
  { id: "sparkle", name: "Sparkle" },
  { id: "swirl", name: "Swirl" },
];

/** Hats carry their own size: a crown is wide and shallow, a party hat tall. */
const HATS: Record<string, { name: string; w: number; bottom: number }> = {
  beanie: { name: "Beanie", w: 0.4, bottom: 0.255 },
  tophat: { name: "Top hat", w: 0.37, bottom: 0.225 },
  crown: { name: "Crown", w: 0.37, bottom: 0.205 },
  headphones: { name: "Headphones", w: 0.5, bottom: 0.335 },
  party: { name: "Party hat", w: 0.23, bottom: 0.245 },
  captain: { name: "Captain", w: 0.42, bottom: 0.245 },
  flower: { name: "Flower", w: 0.21, bottom: 0.235 },
  straw: { name: "Sun hat", w: 0.5, bottom: 0.255 },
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

export interface Face {
  eyes: string;
  mouth: string;
  cheeks: string;
  hat: string | null;
  cosmetic: string | null;
}

export const DEFAULT_LOOK: Face = { ...DEFAULT_FACE, hat: null, cosmetic: null };

/** Where one render's painted features sat, as fractions of its 512² canvas. */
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

const ANCHORS: Record<string, Anchors> = {
  ink: { mid: 0.4902, eyeDx: 0.125, eyeY: 0.4189, eyeW: 0.1367, mouthX: 0.4893, mouthY: 0.5391, mouthW: 0.1738 },
  abyss: { mid: 0.5068, eyeDx: 0.1338, eyeY: 0.396, eyeW: 0.1484, mouthX: 0.5059, mouthY: 0.5186, mouthW: 0.1836 },
  lume: { mid: 0.5034, eyeDx: 0.1333, eyeY: 0.4014, eyeW: 0.1475, mouthX: 0.5039, mouthY: 0.5244, mouthW: 0.1836 },
  jelly: { mid: 0.5034, eyeDx: 0.1353, eyeY: 0.4019, eyeW: 0.1494, mouthX: 0.5029, mouthY: 0.5264, mouthW: 0.1855 },
  coral: { mid: 0.5059, eyeDx: 0.1338, eyeY: 0.4019, eyeW: 0.1484, mouthX: 0.5059, mouthY: 0.5254, mouthW: 0.1836 },
  sunset: { mid: 0.5068, eyeDx: 0.1357, eyeY: 0.4038, eyeW: 0.1504, mouthX: 0.5068, mouthY: 0.5273, mouthW: 0.1855 },
  kelp: { mid: 0.5054, eyeDx: 0.1343, eyeY: 0.4048, eyeW: 0.1475, mouthX: 0.5049, mouthY: 0.5293, mouthW: 0.1855 },
  rose: { mid: 0.5034, eyeDx: 0.1343, eyeY: 0.4043, eyeW: 0.1475, mouthX: 0.5039, mouthY: 0.5283, mouthW: 0.1836 },
  pebble: { mid: 0.5068, eyeDx: 0.1338, eyeY: 0.4048, eyeW: 0.1465, mouthX: 0.5068, mouthY: 0.5293, mouthW: 0.1816 },
};

/* The cheeks sit outside the eyes; these ratios come from the black render,
   where the gold dots isolate cleanly, and hold on every other colour. */
const CHEEK_DX = 1.692;
const CHEEK_DY = 0.093;
const CHEEK_W = 0.533;
/** A few marks need more room than a single dot — freckles are a cluster. */
const CHEEK_SCALE: Record<string, number> = { freckles: 1.45, sparkle: 1.15, swirl: 1.15 };

function anchors(colorway: string): Anchors {
  return ANCHORS[colorway] ?? ANCHORS.ink;
}

/** His body with the painted face erased, ready to be given a new one. */
export function facelessBase(colorway: string): string {
  return BASES[`./img/base-${colorway}.webp`] ?? BASES["./img/base-ink.webp"];
}

/** Where the eyes land, so the blink can sit on them. */
export function eyeBoxes(colorway: string): { x: number; y: number; w: number; h: number }[] {
  const a = anchors(colorway);
  return [
    { x: a.mid - a.eyeDx, y: a.eyeY, w: a.eyeW, h: a.eyeW * 1.09 },
    { x: a.mid + a.eyeDx, y: a.eyeY, w: a.eyeW, h: a.eyeW * 1.09 },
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
}

function has(list: PartOption[], id: string | null | undefined): boolean {
  return !!id && list.some((p) => p.id === id);
}

/** A look with every field checked — anything unrecognised falls back. */
export function resolveFace(raw: Partial<Face> | null | undefined): Face {
  return {
    eyes: has(EYE_PARTS, raw?.eyes) ? raw!.eyes! : DEFAULT_FACE.eyes,
    mouth: has(MOUTH_PARTS, raw?.mouth) ? raw!.mouth! : DEFAULT_FACE.mouth,
    cheeks: has(CHEEK_PARTS, raw?.cheeks) ? raw!.cheeks! : DEFAULT_FACE.cheeks,
    hat: has(HAT_PARTS, raw?.hat) ? raw!.hat! : null,
    cosmetic: has(COSMETIC_PARTS, raw?.cosmetic) ? raw!.cosmetic! : null,
  };
}

/**
 * Has the player actually changed anything? While the answer is no we keep
 * showing his own photograph — the real picture beats any rebuild of it.
 */
export function isCustomised(f: Face): boolean {
  return (
    f.eyes !== DEFAULT_FACE.eyes ||
    f.mouth !== DEFAULT_FACE.mouth ||
    f.cheeks !== DEFAULT_FACE.cheeks ||
    f.hat !== null ||
    f.cosmetic !== null
  );
}

/** Extras are sized off the face they land on, so they travel across colours. */
function cosmeticLayer(id: string, a: Anchors): PartLayer {
  const src = sprite(`pt-cos-${id}`);
  switch (id) {
    case "glasses":
      return { key: "cosmetic", src, x: a.mid, y: a.eyeY, w: 2 * a.eyeDx + a.eyeW * 1.15, anchor: "center" };
    case "eyepatch":
      return { key: "cosmetic", src, x: a.mid + a.eyeDx, y: a.eyeY, w: a.eyeW * 1.45, anchor: "center" };
    case "moustache":
      return { key: "cosmetic", src, x: a.mouthX, y: a.mouthY - 0.042, w: a.mouthW * 1.4, anchor: "center" };
    default: // lipstick sits where the mouth is
      return { key: "cosmetic", src, x: a.mouthX, y: a.mouthY, w: a.mouthW * 0.95, anchor: "center" };
  }
}

/** The layers to draw over the faceless base, back to front. */
export function faceLayers(f: Face, colorway = "ink"): PartLayer[] {
  const a = anchors(colorway);
  const cheekW = a.eyeW * CHEEK_W * (CHEEK_SCALE[f.cheeks] ?? 1);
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
    { key: "eye-l", src: sprite(`pt-eye-${f.eyes}-l`), x: a.mid - a.eyeDx, y: a.eyeY, w: a.eyeW, anchor: "center" },
    { key: "eye-r", src: sprite(`pt-eye-${f.eyes}-r`), x: a.mid + a.eyeDx, y: a.eyeY, w: a.eyeW, anchor: "center" },
    { key: "mouth", src: sprite(`pt-mouth-${f.mouth}`), x: a.mouthX, y: a.mouthY, w: a.mouthW, anchor: "center" },
  ];
  if (f.cosmetic) out.push(cosmeticLayer(f.cosmetic, a));
  if (f.hat) {
    const h = HATS[f.hat];
    out.push({ key: "hat", src: sprite(`pt-hat-${f.hat}`), x: a.mid, y: h.bottom, w: h.w, anchor: "bottom" });
  }
  return out;
}

/** One part on its own, for the picker's thumbnails. */
export function partThumb(kind: "eye" | "mouth" | "cheek" | "hat" | "cos", id: string): string {
  return sprite(kind === "eye" || kind === "cheek" ? `pt-${kind}-${id}-l` : `pt-${kind}-${id}`);
}
