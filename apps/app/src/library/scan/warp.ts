/**
 * The pixel half of the scanner: take the photo, the four page corners, and hand back
 * a flat rectangular page — the step that turns a snapshot of sheet music on a desk
 * into something that reads like a scan.
 *
 * Three choices are load-bearing here, and all three are about not destroying staff
 * lines, which are the entire subject of the photograph:
 *
 *   - INVERSE mapping. We iterate the OUTPUT and pull colour from the source, never
 *     the other way round. Pushing source pixels forward is the obvious reading of
 *     "warp the photo", and it is wrong: wherever the homography magnifies (the far
 *     edge of a tilted page, always), adjacent source pixels land two or more output
 *     pixels apart and everything between them is simply never written — a page
 *     stippled with holes. Iterating the output makes coverage total by construction,
 *     because every destination pixel is visited exactly once.
 *   - We therefore solve the homography FROM the output rectangle TO the source quad,
 *     which is the direction inverse mapping actually needs. Solving the intuitive
 *     direction and inverting the matrix is the same map with an extra numerical step
 *     and a chance to be subtly wrong; asking `solveHomography` for the map we want is
 *     free.
 *   - BILINEAR sampling. Nearest-neighbour is cheaper and looks fine on photographs of
 *     objects, but a staff line is a ~1px near-horizontal stroke, and point-sampling a
 *     rotated 1px stroke makes it break into a dotted stair-step. Blending the four
 *     neighbours keeps the line continuous at the cost of slight softness, which is the
 *     right trade when the output is going to be read (and OMR'd) rather than admired.
 *
 * COST: strictly O(outW * outH) — one projective divide and four texel fetches per
 * output pixel, with no allocation in the loop. Measured ~150ms for a 12MP (4032x3024)
 * capture flattened to A4-at-300dpi (2480x3508, 8.7MP) on an M-series Mac, i.e. ~17ns
 * per output pixel; budget several times that on phone hardware. Note the cost scales
 * with the OUTPUT size, not the input — a huge photo cropped to a small page is cheap.
 * Either way this is the most expensive stage of the scan pipeline by a wide margin, so
 * callers should treat it as an awaited/background step, never per animation frame.
 *
 * DOM-free like the rest of the pipeline: `RgbaImage` is structurally an `ImageData`,
 * so the UI passes canvas pixels straight in and puts the result straight back.
 */
import type { Quad, RgbaImage } from "./geom.ts";
import { solveHomography } from "./perspective.ts";

/**
 * Flatten the region of `src` bounded by `quad` into an `outW` x `outH` rectangle.
 *
 * Output pixels whose source point lands outside the photo come back opaque WHITE.
 * A scan letterboxes to paper, not to transparent black: transparency composites
 * unpredictably downstream (PDF encode, thumbnails, dark-mode surfaces) and black
 * borders would be read by the OMR stage as page content.
 */
export function warpToRect(src: RgbaImage, quad: Quad, outW: number, outH: number): RgbaImage {
  if (!Number.isInteger(outW) || !Number.isInteger(outH) || outW < 1 || outH < 1) {
    throw new Error(`warpToRect: output size must be positive integers, got ${outW}x${outH}`);
  }

  const dst = new Uint8ClampedArray(outW * outH * 4);
  // Pre-fill white. This is both the out-of-bounds colour and the alpha channel for
  // every pixel at once, so the hot loop only ever writes RGB and never touches alpha.
  dst.fill(255);

  const rect: Quad = [
    { x: 0, y: 0 },
    { x: outW, y: 0 },
    { x: outW, y: outH },
    { x: 0, y: outH },
  ];
  const h = solveHomography(rect, quad);

  // Hoisted into locals: these are read millions of times, and property loads off an
  // array-typed binding inside a tight loop are measurably worse than plain numbers.
  const h0 = h[0];
  const h1 = h[1];
  const h2 = h[2];
  const h3 = h[3];
  const h4 = h[4];
  const h5 = h[5];
  const h6 = h[6];
  const h7 = h[7];
  const h8 = h[8];

  const sw = src.width;
  const sh = src.height;
  const sd = src.data;
  const maxX = sw - 1;
  const maxY = sh - 1;

  let o = 0;
  for (let v = 0; v < outH; v++) {
    // Sample at PIXEL CENTRES (+0.5), not at integer corners. With centres, an
    // identity warp lands exactly on source pixel centres and reproduces the image
    // bit-for-bit; sampling corners biases every output by half a pixel up-left, which
    // over a full page is a visible smear of otherwise-sharp notation.
    const y = v + 0.5;

    // DELIBERATE HOT-LOOP EXCEPTION to reusing `applyHomography`: we inline its
    // arithmetic. The helper allocates a fresh `Pt` per call, which at ~9M calls is
    // millions of short-lived objects and the GC pressure dominates the actual maths.
    // Inlining also exposes the incremental form below. `applyHomography` remains the
    // right thing to call literally everywhere else.
    //
    // Incremental evaluation: the numerators and the denominator are all AFFINE in x,
    // so stepping one pixel right is three adds rather than six multiplies. The
    // projective divide is the only thing that has to happen per pixel.
    let nx = h0 * 0.5 + h1 * y + h2;
    let ny = h3 * 0.5 + h4 * y + h5;
    let nd = h6 * 0.5 + h7 * y + h8;

    for (let u = 0; u < outW; u++, o += 4, nx += h0, ny += h3, nd += h6) {
      const sx = nx / nd;
      const sy = ny / nd;

      // Also the guard for nd === 0 (the map's horizon crossing the output) and for any
      // NaN that implies: both make these comparisons false, so such pixels fall through
      // to the pre-filled white rather than reading garbage or throwing mid-page.
      if (!(sx >= 0 && sx < sw && sy >= 0 && sy < sh)) continue;

      // Back off the half-pixel to get the lower-left neighbour of the sample point.
      const fx = sx - 0.5;
      const fy = sy - 0.5;
      let x0 = Math.floor(fx);
      let y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      let x1 = x0 + 1;
      let y1 = y0 + 1;

      // Clamp rather than skip: the outer half-pixel border of a valid sample legitimately
      // reaches one texel past the edge. Clamping repeats the edge pixel (weight is small
      // there anyway); skipping would draw a white hairline around every scan.
      if (x0 < 0) x0 = 0;
      else if (x0 > maxX) x0 = maxX;
      if (x1 < 0) x1 = 0;
      else if (x1 > maxX) x1 = maxX;
      if (y0 < 0) y0 = 0;
      else if (y0 > maxY) y0 = maxY;
      if (y1 < 0) y1 = 0;
      else if (y1 > maxY) y1 = maxY;

      const rowA = y0 * sw;
      const rowB = y1 * sw;
      const i00 = (rowA + x0) * 4;
      const i10 = (rowA + x1) * 4;
      const i01 = (rowB + x0) * 4;
      const i11 = (rowB + x1) * 4;

      const wx1 = tx;
      const wx0 = 1 - tx;
      const wy1 = ty;
      const wy0 = 1 - ty;
      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      // Uint8ClampedArray rounds and clamps on store, so no Math.round here.
      dst[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      dst[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      dst[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      // Alpha intentionally untouched — already 255 from the fill. The source's own alpha
      // is discarded: a scanned page is opaque paper whatever the capture surface claimed.
    }
  }

  return { width: outW, height: outH, data: dst };
}
