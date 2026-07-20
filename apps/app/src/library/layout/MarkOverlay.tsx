/**
 * The marks layer: an SVG sheet of glass over the frozen engraving.
 *
 * WHY IT IS THIS THIN: there is no jsdom in this project, so nothing in this file can be
 * unit-tested. Everything that could be wrong in an interesting way has therefore been pushed
 * out — anchor resolution to `annot/anchors.ts`, stroke geometry and glyph choice to
 * `markRender.ts`, the pen/finger policy to `penRouting.ts`, document mutation to
 * `annot/markDoc.ts`. What is left here is the part that genuinely needs a DOM: coordinate
 * transforms off real pointer events, and `<path>`/`<text>` elements.
 *
 * WHY IT LIVES INSIDE THE TRANSFORMED LAYER: the overlay is a sibling of the OSMD host inside
 * the same scaled wrapper, so it inherits the viewport transform for free and its coordinates
 * are always the frozen rendering's own pixels. The alternative — an overlay outside the
 * transform, positioned in screen pixels — is what the existing flag overlays did, and it is
 * why `.score-wrap.pinching` has to hide them mid-gesture: they do not ride the transform and
 * float out of place. Inside the layer there is nothing to hide and nothing to recompute.
 *
 * POINTER COORDINATES: a pointer event arrives in client pixels, and the layer under it is
 * scaled by the viewport transform, so `getBoundingClientRect` on the layer already reflects
 * that scale. Dividing by it recovers the frozen rendering's coordinates, which is the space
 * every anchor and every stored stroke is expressed in. That division is the only reason a
 * mark drawn at 300% zoom lands in the same place as one drawn at 60%.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LayoutSnapshot } from "../annot/anchors.ts";
import { anchorToPoint, placeAnchored, pointToAnchor } from "../annot/anchors.ts";
import type { Mark, MarkPt, StampSymbol } from "../annot/types.ts";
import { INK_SIMPLIFY_TOLERANCE, simplify, toPath } from "../annot/inkGeom.ts";
import {
  INK_WIDTH_STAFF_SPACES,
  drawMarks,
  hitMarkEngraved,
  pageAtPoint,
  toMarkUnits,
  type RenderGeometry,
} from "./markRender.ts";
import { isPenPointer, penSeenForRouting, routePointer, type AnnotTool } from "./penRouting.ts";

interface MarkOverlayProps {
  marks: readonly Mark[];
  snapshot: LayoutSnapshot;
  geometry: RenderGeometry;
  /** Size of the frozen rendering in its own pixels — the SVG's coordinate box. */
  hostSize: { width: number; height: number };
  /** The viewport transform currently applied to the layer this sits in. */
  viewScale: number;
  tool: AnnotTool;
  stampSymbol: StampSymbol;
  inkColor: string;
  layer: "student" | "teacher";
  onAdd: (mark: Mark) => void;
  onErase: (ids: string[]) => void;
  /** How many marks could not be placed against the current layout. Never silent. */
  onSkipped?: (count: number) => void;
  /**
   * Has a Pencil been seen on this surface this session? Owned by the parent (it also drives the
   * tool bar), passed down so the touch-action below is REACTIVE: the frame a Pencil first
   * lands, the finger must switch from drawing to scrolling, and a ref cannot re-render to make
   * that happen. The synchronous routing still reads `penSeenRef` (a ref is the only value
   * available inside a pointerdown before React commits), and the two agree because the same
   * event that sets the ref calls `onPenSeen`.
   */
  penSeen: boolean;
  /** Fired the first time a `pen` pointer is observed, so the parent can latch its state and
   *  arm a writer if it was in read mode. */
  onPenSeen: () => void;
}

/** Ids only have to be unique within one document; `randomUUID` is absent in older WebViews. */
function newId(): string {
  const c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function MarkOverlay({
  marks,
  snapshot,
  geometry,
  hostSize,
  viewScale,
  tool,
  stampSymbol,
  inkColor,
  layer,
  onAdd,
  onErase,
  onSkipped,
  penSeen,
  onPenSeen,
}: MarkOverlayProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const penSeenRef = useRef(false);
  const strokeRef = useRef<{ pointerId: number; points: MarkPt[] } | null>(null);
  const erasedRef = useRef<Set<string>>(new Set());
  const [preview, setPreview] = useState<string>("");

  const placement = useMemo(() => placeAnchored(marks, snapshot), [marks, snapshot]);
  const render = useMemo(() => drawMarks(placement.placed, geometry), [placement, geometry]);
  const drawn = render.drawn;

  // Marks the current layout cannot place are never silently dropped — `placeAnchored` hands
  // them back and the count goes to the caller, which is the only reason a student would ever
  // find out that a re-import moved their fingerings out of reach. Reported from an effect
  // rather than during render: the caller almost certainly turns this into state of its own.
  //
  // BOTH stages count. A mark can survive anchor resolution and still not be drawable — its
  // page may not be in `pageOrigins` yet after a partial render — and reporting only the first
  // stage told the user "0 skipped" about marks that were not on screen. Anything that went in
  // and did not come out is a skip, wherever it was lost.
  const skipped = placement.skipped.length + render.skipped.length;
  useEffect(() => {
    onSkipped?.(skipped);
  }, [skipped, onSkipped]);

  /** Client pixels -> the frozen rendering's own pixels. */
  const toHost = useCallback(
    (e: { clientX: number; clientY: number }): MarkPt | null => {
      const el = svgRef.current;
      if (!el || !(viewScale > 0)) return null;
      const r = el.getBoundingClientRect();
      return { x: (e.clientX - r.left) / viewScale, y: (e.clientY - r.top) / viewScale };
    },
    [viewScale],
  );

  /** Host pixels -> the page-local point `anchors.ts` speaks, or null off the pages. */
  const toPagePoint = useCallback(
    (p: MarkPt): { page: number; x: number; y: number } | null => {
      const page = pageAtPoint(p, geometry);
      if (page === null) return null;
      const origin = geometry.pageOrigins[page];
      if (!origin) return null;
      return { page, x: p.x - origin.x, y: p.y - origin.y };
    },
    [geometry],
  );

  const eraseAt = useCallback(
    (host: MarkPt) => {
      const hits: string[] = [];
      for (const { item, point } of placement.placed) {
        if (erasedRef.current.has(item.id)) continue;
        const local = toMarkUnits(host, point, geometry, viewScale);
        if (!local) continue;
        // Every kind, not just ink: a stamp IS the mark type this surface exists for, and
        // skipping it made a misplaced fingering permanent once undo ran out.
        if (hitMarkEngraved(item, local.point, local.radius)) hits.push(item.id);
      }
      if (hits.length === 0) return;
      for (const id of hits) erasedRef.current.add(id);
      onErase(hits);
    },
    [placement, geometry, viewScale, onErase],
  );

  const handleDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    // Latch the Pencil on its first contact, and tell the parent so the bar and the finger's
    // touch-action re-render. The ref is what this handler reads synchronously below; the
    // callback is what makes the change visible.
    if (isPenPointer(e.pointerType) && !penSeenRef.current) {
      penSeenRef.current = true;
      onPenSeen();
    }
    // Route on BOTH latches (see `penSeenForRouting`): the Pencil commonly arms the writer via
    // ScoreView's sheet handler BENEATH this overlay, which sets the parent `penSeen` prop true
    // but never touches our local ref — reading the ref alone would then let a finger draw in
    // Pencil-only mode. A remount that resets the ref while the prop persists is the same trap.
    const penSeenNow = penSeenForRouting(penSeen, penSeenRef.current);
    const action = routePointer({ tool, pointerType: e.pointerType, penSeen: penSeenNow });
    if (action === "pan") return; // let the scroll container have it

    const host = toHost(e);
    if (!host) return;
    e.preventDefault();
    e.stopPropagation(); // a stamp tap must not also seek playback
    e.currentTarget.setPointerCapture(e.pointerId);

    if (action === "stamp") {
      const pp = toPagePoint(host);
      if (!pp) return;
      const anchor = pointToAnchor(pp, snapshot, "note");
      if (!anchor) return;
      onAdd({ kind: "stamp", id: newId(), anchor, layer, at: Date.now(), symbol: stampSymbol });
      return;
    }
    if (action === "erase") {
      erasedRef.current = new Set();
      strokeRef.current = { pointerId: e.pointerId, points: [] };
      eraseAt(host);
      return;
    }
    strokeRef.current = { pointerId: e.pointerId, points: [host] };
    setPreview(toPath([host]));
  };

  const handleMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return;
    const host = toHost(e);
    if (!host) return;
    const action = routePointer({
      tool,
      pointerType: e.pointerType,
      penSeen: penSeenForRouting(penSeen, penSeenRef.current),
    });
    if (action === "erase") {
      eraseAt(host);
      return;
    }
    stroke.points.push(host);
    setPreview(toPath(stroke.points));
  };

  const handleUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return;
    strokeRef.current = null;
    setPreview("");
    if (tool !== "pen" && tool !== "highlighter") return;
    const first = stroke.points[0];
    if (!first) return;
    const pp = toPagePoint(first);
    if (!pp) return;
    // Ink gets a REGION anchor, not a note anchor: a slur or a circle spans notes and is drawn
    // in the space between them, so asking for the strongest anchor would attach the whole
    // stroke to whichever note happened to be nearest its first sample.
    const anchor = pointToAnchor(pp, snapshot, "region");
    if (!anchor) return;
    const origin = anchorToPoint(anchor, snapshot);
    if (!origin || origin.unit !== "px") return;
    const pageOrigin = geometry.pageOrigins[origin.page];
    if (!pageOrigin || !(geometry.staffSpacePx > 0)) return;
    const ox = pageOrigin.x + origin.x;
    const oy = pageOrigin.y + origin.y;
    // Stored relative to the anchor and in staff spaces — the two properties that make the
    // stroke survive a re-layout and a zoom respectively.
    const rel = stroke.points.map((p) => ({
      x: (p.x - ox) / geometry.staffSpacePx,
      y: (p.y - oy) / geometry.staffSpacePx,
    }));
    const points = simplify(rel, INK_SIMPLIFY_TOLERANCE);
    if (points.length === 0) return;
    onAdd({
      kind: "ink",
      id: newId(),
      anchor,
      layer,
      at: Date.now(),
      tool,
      points,
      color: inkColor,
      width: INK_WIDTH_STAFF_SPACES[tool],
    });
  };

  // A mid-stroke `pointercancel` COMMITS the partial ink rather than dropping it — the same
  // choice the PDF reader's overlay makes (`onPointerCancel={onUp}`). `touch-action: none`
  // suppresses the scroll-triggered cancel that made the feature unusable, but it does not
  // eliminate every source on iOS WKWebView (a system interruption, an incoming notification, a
  // Control-Center edge swipe, a second concurrent touch stealing the captured pointer). If one
  // of those still fires, the Pencil line the user drew must be KEPT, not silently lost — that
  // silent loss is the exact failure class this whole layer's fix targets. `handleUp` already
  // does the right thing for every tool: it commits pen/highlighter ink, and for erase/stamp it
  // just clears the (already-applied-incrementally) in-progress state, so routing cancel here is
  // safe. It reads `e.pointerId`, which a `pointercancel` event carries, so the id guard holds.
  const handleCancel = handleUp;

  // `select` hands every event straight through to the sheet below (tap-to-seek, scrolling).
  // With a tool armed we take pointer events AND freeze native gestures on this layer — see the
  // `touch-action` note below.
  const interactive = tool !== "select";
  const previewWidth =
    (tool === "highlighter" ? INK_WIDTH_STAFF_SPACES.highlighter : INK_WIDTH_STAFF_SPACES.pen) *
    geometry.staffSpacePx;

  return (
    <svg
      ref={svgRef}
      width={hostSize.width}
      height={hostSize.height}
      viewBox={`0 0 ${hostSize.width} ${hostSize.height}`}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: hostSize.width,
        height: hostSize.height,
        pointerEvents: interactive ? "auto" : "none",
        // With a tool armed this layer is ALWAYS `touch-action: none`, whether the writer is a
        // finger or a Pencil. That is the fix for the broken-off stroke: `auto` let iOS decide a
        // Pencil drag past ~1cm was a scroll and fire `pointercancel`, ending the line — and
        // preventDefault on pointerdown does NOT reliably stop that on iOS, only touch-action
        // does. `none` means the pen owns its pointer for the whole stroke, so the line is
        // continuous and the pen never scrolls or turns a page. The cost is that a FINGER can no
        // longer scroll natively here once a Pencil is in use, so ScoreView drives the finger's
        // pan (and its existing pinch) by hand from the wrap's touch listeners — the GoodNotes
        // split: pen writes, finger navigates.
        touchAction: interactive ? "none" : "auto",
      }}
      onPointerDown={interactive ? handleDown : undefined}
      onPointerMove={interactive ? handleMove : undefined}
      onPointerUp={interactive ? handleUp : undefined}
      onPointerCancel={interactive ? handleCancel : undefined}
      // A pointerdown that stops propagating does NOT stop the click the browser synthesises
      // afterwards, so without this a tap that placed a fingering would ALSO reach the sheet's
      // tap-to-seek handler and jump playback.
      onClick={interactive ? (e) => e.stopPropagation() : undefined}
    >
      {drawn.map((d) =>
        d.kind === "ink" ? (
          <path
            key={d.id}
            d={d.d}
            fill="none"
            stroke={d.color}
            strokeWidth={d.widthPx}
            strokeOpacity={d.opacity}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : d.kind === "stamp" ? (
          <text
            key={d.id}
            x={d.x}
            y={d.y}
            fontSize={d.fontPx}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#1a1a1a"
            style={{ fontWeight: 600 }}
          >
            {d.glyph}
          </text>
        ) : (
          <text key={d.id} x={d.x} y={d.y} fontSize={d.fontPx} fill="#1a1a1a">
            {d.text}
          </text>
        ),
      )}
      {preview && (
        <path
          d={preview}
          fill="none"
          stroke={inkColor}
          strokeWidth={previewWidth}
          strokeOpacity={tool === "highlighter" ? 0.35 : 1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
