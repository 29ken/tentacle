/**
 * Inky's face, as parts.
 *
 * Ken's brief: build the face the way a game character creator does — pick
 * eyes, a mouth, cheeks, a hat and an extra — instead of choosing a whole
 * pre-drawn expression.
 *
 * Every part is cut from Ken's own render sheets and placed on the SAME 512²
 * canvas the character renders use. The anchors were MEASURED off the original
 * render's painted face (the gold cheeks and the white eyes/mouth are the only
 * saturated and the only bright regions on a black vinyl toy, so they isolate
 * cleanly), then re-centred on the blank base's dome axis. That is why a face
 * built from parts lands exactly where his painted one always was.
 *
 * Parts need the BLANK base — the coloured renders have their faces baked in,
 * and a thin mouth like the flat line would not cover the painted smile
 * underneath. So choosing any custom part switches the body to the blank
 * render, which exists in black only until Ken shoots the coloured blanks.
 *
 * Nothing here is earned, priced, timed or randomised — cosmetics stay free.
 */

/**
 * Sprites are globbed rather than imported one by one: there are 48 of them.
 * `?no-inline` matters — most parts are under Vite's 4KB inline limit, and
 * base64-ing them put 116KB of art into the JS bundle. As URLs they cost a few
 * bytes each and only the ones actually worn are ever fetched.
 */
const SPRITES = import.meta.glob("./img/pt-*.webp", {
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
  beanie: { name: "Beanie", w: 0.43, bottom: 0.25 },
  tophat: { name: "Top hat", w: 0.4, bottom: 0.215 },
  crown: { name: "Crown", w: 0.4, bottom: 0.19 },
  headphones: { name: "Headphones", w: 0.52, bottom: 0.33 },
  party: { name: "Party hat", w: 0.25, bottom: 0.235 },
  captain: { name: "Captain", w: 0.44, bottom: 0.235 },
  flower: { name: "Flower", w: 0.23, bottom: 0.23 },
  straw: { name: "Sun hat", w: 0.52, bottom: 0.245 },
};

/** Extras sit on the face itself, each with its own spot. */
const COSMETICS: Record<string, { name: string; x: number; y: number; w: number }> = {
  moustache: { name: "Moustache", x: 0.5, y: 0.487, w: 0.26 },
  lips: { name: "Lipstick", x: 0.5, y: 0.541, w: 0.165 },
  glasses: { name: "Glasses", x: 0.5, y: 0.416, w: 0.43 },
  eyepatch: { name: "Eyepatch", x: 0.628, y: 0.408, w: 0.215 },
};

export const HAT_PARTS: PartOption[] = Object.entries(HATS).map(([id, h]) => ({ id, name: h.name }));
export const COSMETIC_PARTS: PartOption[] = Object.entries(COSMETICS).map(([id, c]) => ({
  id,
  name: c.name,
}));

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

/* Measured off the original render, re-centred on the blank base's dome. */
const FACE_X = 0.5;
const EYE = { dx: 0.1255, y: 0.4155, w: 0.135 };
const CHEEK = { dx: 0.2125, y: 0.512, w: 0.072 };
const MOUTH = { y: 0.539, w: 0.17 };

/** Where the eyes land, for the blink to sit on his own eyes. */
export const EYE_BOXES: { x: number; y: number; w: number; h: number }[] = [
  { x: FACE_X - EYE.dx, y: EYE.y, w: EYE.w, h: EYE.w * 1.09 },
  { x: FACE_X + EYE.dx, y: EYE.y, w: EYE.w, h: EYE.w * 1.09 },
];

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
 * showing his own photograph — which is a better picture than any rebuild of
 * it, and keeps every colourway working.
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

/** The layers to draw over the blank base, back to front. */
export function faceLayers(f: Face): PartLayer[] {
  const out: PartLayer[] = [
    {
      key: "cheek-l",
      src: sprite(`pt-cheek-${f.cheeks}-l`),
      x: FACE_X - CHEEK.dx,
      y: CHEEK.y,
      w: CHEEK.w,
      anchor: "center",
    },
    {
      key: "cheek-r",
      src: sprite(`pt-cheek-${f.cheeks}-r`),
      x: FACE_X + CHEEK.dx,
      y: CHEEK.y,
      w: CHEEK.w,
      anchor: "center",
    },
    {
      key: "eye-l",
      src: sprite(`pt-eye-${f.eyes}-l`),
      x: FACE_X - EYE.dx,
      y: EYE.y,
      w: EYE.w,
      anchor: "center",
    },
    {
      key: "eye-r",
      src: sprite(`pt-eye-${f.eyes}-r`),
      x: FACE_X + EYE.dx,
      y: EYE.y,
      w: EYE.w,
      anchor: "center",
    },
    { key: "mouth", src: sprite(`pt-mouth-${f.mouth}`), x: FACE_X, y: MOUTH.y, w: MOUTH.w, anchor: "center" },
  ];
  if (f.cosmetic) {
    const c = COSMETICS[f.cosmetic];
    out.push({ key: "cosmetic", src: sprite(`pt-cos-${f.cosmetic}`), x: c.x, y: c.y, w: c.w, anchor: "center" });
  }
  if (f.hat) {
    const h = HATS[f.hat];
    out.push({ key: "hat", src: sprite(`pt-hat-${f.hat}`), x: FACE_X, y: h.bottom, w: h.w, anchor: "bottom" });
  }
  return out;
}

/** One part on its own, for the picker's thumbnails. */
export function partThumb(kind: "eye" | "mouth" | "cheek" | "hat" | "cos", id: string): string {
  return sprite(kind === "eye" || kind === "cheek" ? `pt-${kind}-${id}-l` : `pt-${kind}-${id}`);
}
