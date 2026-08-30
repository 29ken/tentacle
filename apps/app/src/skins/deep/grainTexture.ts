/**
 * A small tiling noise texture, generated once and cached — the CSS
 * background-image for the grain overlay (deep.css .hx-grain).
 *
 * A BAKED TILING PNG, NOT SVG. A plain canvas noise pass blended over the
 * scene with mix-blend-mode:overlay is the cheap, WKWebView-safe way to do
 * film grain: SVG's feTurbulence has a documented history of slow or
 * inconsistent rendering on iOS WebViews, where this runs. Baking it once to
 * a data: URI costs nothing per frame — the compositor paints it, the GPU's
 * render pipeline never touches it.
 *
 * The hash is the standard GLSL noise hash (sin-fract), not Math.random: it
 * looks exactly like real per-pixel white noise, and it means this texture is
 * the same texture every time the app runs rather than a fresh roll each
 * load — reproducible without needing a seeded RNG.
 */
let cached: string | null = null;

const hash = (x: number, y: number): number => {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

export function grainDataUrl(): string {
  if (cached) return cached;
  const s = 96;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d");
  if (!g) return "";
  const img = g.createImageData(s, s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      const n = Math.round(hash(x, y) * 255);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  cached = c.toDataURL("image/png");
  return cached;
}
