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
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LayoutSnapshot } from "../annot/anchors.ts";
import { anchorToPoint, placeAnchored, pointToAnchor, staffSpacePxAt } from "../annot/anchors.ts";
import type { Anchor, Mark, MarkPt, StampSymbol } from "../annot/types.ts";
import { INK_SIMPLIFY_TOLERANCE, simplify, toPath } from "../annot/inkGeom.ts";
import {
  INK_WIDTH_STAFF_SPACES,
  PIXEL_INK_SIMPLIFY_TOLERANCE,
  TAPE_WIDTH_STAFF_SPACES,
  drawMarks,
  hitMarkEngraved,
  pageAtPoint,
  splitStrokeToPixelInk,
  toMarkUnits,
  type RenderGeometry,
} from "./markRender.ts";
import { fountainOutline, simplifyStroke } from "../annot/fountain.ts";
import { TAPE_COLOR } from "../annot/exportPdf.ts";
import {
  isPenPointer,
  routePointer,
  secondFingerNavigates,
  type AnnotTool,
} from "./penRouting.ts";

interface MarkOverlayProps {
  marks: readonly Mark[];
  snapshot: LayoutSnapshot;
  geometry: RenderGeometry;
  /** Size of the frozen rendering in its own pixels — the SVG's coordinate box. */
  hostSize: { width: number; height: number };
  /** The viewport transform currently applied to the layer this sits in. */
  viewScale: number;
  /**
   * The engraving under this overlay is FROZEN — laid out once, zoomed only by a CSS transform,
   * never reflowed (`omr/ScoreView`). When set, freehand ink is anchored to the PAGE (a `pixel`
   * anchor, a fraction of the fixed page) instead of to a single measure, so a stroke spanning
   * several systems or a page turn is stored on its own page rather than clipped to one barline —
   * `splitStrokeToPixelInk`. Leave OFF for a surface that still re-lays-out on a size or rotation
   * change (`library/FullscreenScore`), where a region anchor's approximate reflow-survival is the
   * better trade. The one thing that would move a frozen page — a page-break edit — is locked by
   * the caller once ink exists, which is why fixing the pages here is safe.
   */
  framePages?: boolean;
  tool: AnnotTool;
  stampSymbol: StampSymbol;
  inkColor: string;
  layer: "student" | "teacher";
  onAdd: (mark: Mark) => void;
  /**
   * A tap with the TEXT tool landed here (a `pixel` anchor). The surface opens its own editor and
   * adds the finished mark through `onAdd` — this overlay never holds the draft, so the keyboard,
   * the panel and the cancel path all live where the rest of the chrome does. Absent = the surface
   * offers no text tool, and such a tap does nothing.
   */
  onTextAt?: (anchor: Anchor) => void;
  onErase: (ids: string[]) => void;
  /** How many marks could not be placed against the current layout. Never silent. */
  onSkipped?: (count: number) => void;
  /**
   * Is the PENCIL the writer right now — the parent's `penMode`, the inverse of the "Draw with
   * finger" toggle? Owned by the parent (it also drives the tool bar) and passed down so this
   * layer's routing is REACTIVE: the frame a Pencil takes over, the finger must switch from
   * drawing to scrolling, and a ref cannot re-render to make that happen.
   *
   * Read as the ONLY routing input — a local sighting latch used to be OR-ed in, which meant one
   * pen contact demoted the finger for the rest of the session, toggle be damned. The pen writes
   * regardless of this (`isDeliberatePointer`), so its own first stroke needs no latch, and the
   * contact that hands writing to the pen re-renders this prop through `onPenSeen`.
   */
  penSeen: boolean;
  /**
   * A `pen` pointer has TOUCHED this surface, so the parent can latch its state — and hand the
   * writing to the Pencil, demoting a finger that was armed as the writer (`notePenContact`).
   *
   * Fired on EVERY pen contact, not only the first. It used to be latched behind a local
   * "have we seen one?" ref, which is right for a one-way sighting but wrong for the demotion: a
   * user who turns "Draw with finger" back on mid-session must have the next pen contact take it
   * off again, and a latch that already fired would never tell the parent.
   */
  onPenSeen: () => void;
  /** Tape colour, for the TAPE tool's strip and its live preview. `PdfReader`'s default when
   *  absent, so a surface that offers the tool without a colour picker still lays sane tape. */
  tapeColor?: string;
  /** Laid as a straight strip from press to release rather than following the drag. */
  tapeStraight?: boolean;
  /** The palette's width slider — a MULTIPLIER over each tool's own default width, exactly as
   *  on the raster surface. 1 when the surface offers no slider. */
  inkWidthScale?: number;
  /**
   * Raised true the instant a pen/finger stroke begins and false when it ends or is cancelled.
   * The parent uses it to FREEZE its own finger-driven pan/pinch (the wrap's touch listeners) for
   * the duration of a stroke: a resting palm or a stray second finger firing a concurrent touch is
   * a gesture that scrolls the sheet out from under the Pencil, and iOS answers that with a
   * `pointercancel` that snaps the line off. Blocking navigation while a stroke is live removes
   * that whole class of interruption. Optional so a caller with no pan of its own can ignore it.
   *
   * `byPen` says WHOSE stroke it is, because only a PEN stroke wants that freeze. A second touch
   * beside a Pencil is a palm; a second touch beside a drawing FINGER is the user pinching to zoom
   * — the gesture that was unreachable while "Draw with finger" was on (see `secondFingerNavigates`
   * in `penRouting.ts`). Parents gate their palm guard on `active && byPen` and keep any
   * native-scroll freeze on `active` alone: a finger stroke must still hold the sheet still.
   */
  onStrokeActiveChange?: (active: boolean, byPen: boolean) => void;
  /**
   * Pointers this layer decided are NAVIGATION, handed back to the surface.
   *
   * Needed by any surface that mounts this overlay through a PORTAL. React propagates events
   * along the React tree, not the DOM tree, so a portalled overlay's events never reach the
   * scroller's own React handlers however deeply nested it is in the real DOM — and because an
   * armed tool also sets `touch-action: none` here, the browser will not scroll from these
   * pointers either. Between the two, a portalling surface loses BOTH ways to navigate unless
   * the pan is driven by hand, which is what these hand back. `PdfReader` learned this the same
   * way and drives its own overlay's `overlayNav*` from exactly this branch.
   *
   * `ScoreView` renders this component inline instead, so its events bubble normally and it
   * passes none of these — which is why they are optional rather than required.
   */
  onNavDown?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onNavMove?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onNavUp?: (e: ReactPointerEvent<SVGSVGElement>) => void;
}

/** A stroke in flight, from first contact to commit. */
interface LiveStroke {
  pointerId: number;
  points: MarkPt[];
  /** Per-point force, aligned with `points` — consumed only by the fountain (variable-width
   *  outline); collected for every stroke because the tool is read at COMMIT time. */
  pressures: number[];
  /** The live preview's base stroke width in host px, frozen at the stroke's first sample so
   *  the fountain outline is not re-scaled mid-line. */
  previewWidthPx: number;
  /** The tool captured at the stroke's FIRST sample — `PdfReader`'s rule: a mid-stroke palette
   *  tap (reachable with the other hand) must not reclassify a line already being drawn. */
  tool: AnnotTool;
  /** Straight-tape mode, captured with the tool for the same reason. */
  straight: boolean;
  /** Was this drawn by a Pencil? Decides what a SECOND contact means — a palm to swallow, or the
   *  other half of a pinch (see `onStrokeActiveChange` and `secondFingerNavigates`). */
  byPen: boolean;
}

/** One clipPath id per mounted overlay — a plain counter, unique within the document without
 *  `useId` (whose `:r1:` tokens are hostile inside a `url(#...)` reference). */
let overlayClipSeq = 0;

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
  framePages,
  tool,
  stampSymbol,
  inkColor,
  layer,
  onAdd,
  onTextAt,
  onErase,
  onSkipped,
  penSeen,
  onPenSeen,
  tapeColor = TAPE_COLOR,
  tapeStraight = false,
  inkWidthScale = 1,
  onStrokeActiveChange,
  onNavDown,
  onNavMove,
  onNavUp,
}: MarkOverlayProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const strokeRef = useRef<LiveStroke | null>(null);
  const erasedRef = useRef<Set<string>>(new Set());
  /**
   * The single `<path>` that shows the stroke UNDER THE PEN, updated by writing its `d` attribute
   * directly — never through React state. The old code held the preview in `useState` and called
   * `setPreview` on every pointermove, i.e. a full re-render (this component plus its `drawn`
   * marks) 60-120x/second while drawing; the frames dropped from that re-render storm stalled the
   * pointer stream until iOS fired `pointercancel` and the line broke. A ref + one `setAttribute`
   * costs nothing and, crucially, never re-renders — so the SVG is never remounted mid-stroke and
   * `setPointerCapture` on the pen is held for the whole line. `d` is left OUT of the JSX so React
   * never manages it: a stray parent re-render can't wipe an in-progress stroke.
   */
  const livePathRef = useRef<SVGPathElement>(null);
  /** The group holding the live path — its `clip-path` is pointed at the starting page's rect
   *  per stroke (imperative, like everything else about the live path). */
  const liveGroupRef = useRef<SVGGElement>(null);
  const paintPreview = (d: string): void => {
    const el = livePathRef.current;
    if (el) el.setAttribute("d", d);
  };

  /**
   * Release the parent's finger-navigation freeze if this overlay is torn down MID-STROKE.
   *
   * `onStrokeActiveChange(true)` is raised at pointerdown and lowered in `handleUp` — which never
   * runs if the component unmounts first (annotation switched off, the score reloaded, a parent
   * that stops rendering the overlay). The parent's flag then stays latched true, and on ScoreView
   * that flag is what makes `onTouchStart` return early: finger pan AND pinch would be dead for
   * the rest of the mount, with nothing to unstick them. A ref for the callback so this is a true
   * unmount-only cleanup rather than one that re-fires whenever the parent passes a new closure.
   */
  const strokeActiveCbRef = useRef(onStrokeActiveChange);
  strokeActiveCbRef.current = onStrokeActiveChange;
  /** Whether WE raised the freeze — `strokeRef` is also set on an erase drag, which never does. */
  const freezeRaisedRef = useRef(false);
  useEffect(
    () => () => {
      if (freezeRaisedRef.current) strokeActiveCbRef.current?.(false, false);
    },
    [],
  );

  /** The pages' union, as a clip: ink (live AND committed) is only ever VISIBLE on a page —
   *  PdfReader parity again, where each page's own SVG clips everything at the page edge. A
   *  stroke that starts on a page and drifts across the grey keeps collecting points (the
   *  committed geometry is untouched), but nothing paints outside the paper. */
  const clipId = useMemo(() => `scoreMarkClip${++overlayClipSeq}`, []);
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
      if (!el) return null;
      const r = el.getBoundingClientRect();
      // The scale comes from the MEASURED rect, not the `viewScale` prop: during a pinch the layer
      // transform is written imperatively and the prop is deliberately stale until the commit, so
      // a Pencil landing mid-pinch would map its points through the pre-pinch scale and the ink
      // would land displaced by the whole pinch delta. The rect always reflects the transform the
      // glass is actually showing; the prop stays as the fallback for a zero-width rect.
      const live = hostSize.width > 0 ? r.width / hostSize.width : viewScale;
      if (!(live > 0)) return null;
      return { x: (e.clientX - r.left) / live, y: (e.clientY - r.top) / live };
    },
    [viewScale, hostSize.width],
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

  /** Pointer force 0..1 for a fountain stroke — `PdfReader`'s own fallback: a finger/mouse
   *  reports 0, which would draw a hairline forever, so anything non-positive is a mid press. */
  const pressureOf = (e: ReactPointerEvent<SVGSVGElement>): number =>
    e.pressure > 0 && e.pressure <= 1 ? e.pressure : 0.5;

  const handleDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    // A pointer arriving while a stroke is already live needs one of two OPPOSITE responses, and
    // telling them apart is what fixes "lift the pen and quickly rewrite, nothing appears" — the
    // same bug PdfReader's overlay hit and documents in its own down handler:
    //
    //  - DIFFERENT pointerId → a genuine second contact (a resting palm, a stray finger) while the
    //    pen is still down. Swallow it; the active stroke keeps its captured pointer.
    //  - SAME pointerId → impossible for a still-live pointer: one physical contact cannot fire two
    //    pointerdowns without an up between them. So it is PROOF the live stroke's `pointerup`
    //    never reached us (WebKit drops it under the synchronous commit a fast re-contact lands
    //    in). Without this branch that dropped up left `strokeRef` latched forever, and the
    //    different-id guard then swallowed EVERY later contact — the pen quietly stopped writing.
    //    Commit the stale stroke (the ink the user drew must be kept) and fall through, so the
    //    re-contact is the stroke that draws.
    const active = strokeRef.current;
    if (active) {
      // A SECOND FINGER beside a FINGER-drawn stroke is a PINCH, not a palm — checked first,
      // because the palm guard below would otherwise swallow the very contact that means "zoom".
      // Abandon the young stroke without committing it (see `secondFingerNavigates`), lower the
      // freeze so the surface's own touch listeners are free to run their pinch, and swallow this
      // pointer: the zoom is driven from touch events on the wrap, not from here.
      if (!active.byPen && secondFingerNavigates(e.pointerType, !penSeen)) {
        abandonStroke();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // Same id = the id was reused for the re-contact (fingers do this). A PEN down is the same
      // proof by TYPE: a palm is never a "pen" pointer, and two pens cannot touch at once — but
      // unlike a finger, the Pencil gets a FRESH pointerId every contact, so the id test alone
      // recovered finger strokes and swallowed every quick pen rewrite as a "palm". The pen was
      // the one that mattered.
      if (active.pointerId === e.pointerId || isPenPointer(e.pointerType)) {
        endStroke(active);
      } else {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    // The Pencil is ON THE GLASS: tell the parent, which latches the sighting AND hands the writing
    // to the pen (`notePenContact`) so a finger armed as the writer is demoted before this stroke
    // is routed. EVERY contact, not just the first — this used to sit behind a local "seen one
    // already?" latch, which is right for a one-way sighting but meant a user who re-armed the
    // finger mid-session never got it taken back off (see `onPenSeen`).
    if (isPenPointer(e.pointerType)) onPenSeen();
    // Route on the PROP alone. Both score shells pass `penMode` here — the user's own call, the
    // inverse of the "Draw with finger" toggle (set at tools-open and by the toggle, never by a
    // stray sighting). OR-ing in the local one-way latch — as this used to — meant one pen contact
    // demoted the finger to navigation for the REST OF THE SESSION, toggle be damned: "finger
    // drawing doesn't work even with the button activated". PdfReader routes on the same
    // toggle-aware value (`penModeNow()`), and a pen pointer draws regardless of any of this
    // (`isDeliberatePointer`), so the pen's own first stroke needs no latch.
    const action = routePointer({ tool, pointerType: e.pointerType, penSeen });
    if (action === "pan") {
      // Hand it back rather than merely declining it: a portalling surface has no other way to
      // see this pointer, and `touch-action: none` means the browser will not act on it either.
      onNavDown?.(e);
      return;
    }

    const host = toHost(e);
    if (!host) return;
    // OFF THE PAGES there is no mark surface at all — PdfReader parity, where the per-page
    // overlays simply do not exist over the backdrop. A tool touch on the grey (the letterbox
    // beside a page, the seam between pages) must do NOTHING: no stroke, no preview, no
    // capture. Without this a grey-started stroke drew its live preview and then vanished at
    // commit (no page to anchor to) — which reads as the reader deleting ink, not as "you
    // cannot write there". SWALLOWED, not merely declined: falling through would hand an
    // armed-tool press to the sheet underneath (the playback-line grab, tap-to-seek), and a
    // pen aiming a mark near the margin must not scrub playback instead.
    if (pageAtPoint(host, geometry) === null) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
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
    if (action === "text") {
      // Text is the one mark whose CONTENT does not exist yet, so the tap only names the place and
      // the surface opens its editor (`PdfReader`'s pattern — a panel, not an input floating at the
      // tap point, which the keyboard would cover). PIXEL, not note: a written note belongs to the
      // spot on the page the player chose, and it is what the PDF reader stores too. No handler
      // (a surface that does not offer text) means the tap does nothing rather than dropping a
      // mark with no words in it.
      const pp = toPagePoint(host);
      if (!pp) return;
      const anchor = pointToAnchor(pp, snapshot, "pixel");
      if (!anchor) return;
      onTextAt?.(anchor);
      return;
    }
    if (action === "erase") {
      erasedRef.current = new Set();
      strokeRef.current = {
        pointerId: e.pointerId,
        points: [],
        pressures: [],
        previewWidthPx: 0,
        tool: "eraser",
        straight: false,
        byPen: isPenPointer(e.pointerType),
      };
      // An erase drag owns the surface exactly as a drawing stroke does, so it raises the same
      // freeze. It did not before, which left the parent's "is a stroke live?" guards blind for
      // its whole duration — and the parent uses those to decide whether it may scroll. A page
      // sliding under an erasing pen deletes marks the user never went near, because every
      // sample is mapped through the layer's own moving bounding box.
      freezeRaisedRef.current = true;
      onStrokeActiveChange?.(true, isPenPointer(e.pointerType));
      eraseAt(host);
      return;
    }
    // The live preview's weight is the STARTING page's staff space — set imperatively (like `d`)
    // so it costs no re-render; on the per-page reader that matches the page under the pen, whose
    // notes are bigger or smaller than the base. The committed segment(s) then take each own
    // page's exact weight. Width includes the palette's slider (a multiplier, PdfReader's rule).
    const startPage = pageAtPoint(host, geometry);
    const startSs = startPage != null ? staffSpacePxAt(geometry, startPage) : geometry.staffSpacePx;
    const widthSs =
      tool === "tape"
        ? TAPE_WIDTH_STAFF_SPACES
        : tool === "highlighter"
          ? INK_WIDTH_STAFF_SPACES.highlighter
          : tool === "fountain"
            ? INK_WIDTH_STAFF_SPACES.fountain
            : INK_WIDTH_STAFF_SPACES.pen;
    const previewWidthPx = widthSs * startSs * inkWidthScale;
    strokeRef.current = {
      pointerId: e.pointerId,
      points: [host],
      pressures: [pressureOf(e)],
      previewWidthPx,
      tool,
      straight: tapeStraight,
      byPen: isPenPointer(e.pointerType),
    };
    // A pen/finger drawing stroke is now live — freeze the parent's finger navigation for its
    // duration (see `onStrokeActiveChange`). A stamp is a tap, not a drag, and never reaches here.
    freezeRaisedRef.current = true;
    onStrokeActiveChange?.(true, isPenPointer(e.pointerType));
    // Every presentation attribute of the live path is written HERE, per stroke, never by React
    // (see the JSX note): the fountain is a FILLED outline, everything else a stroked centreline.
    // The live stroke is clipped to its STARTING page — `PdfReader`'s per-page capture cannot
    // even leave the page; here the one overlay spans every page, so the clip is set per stroke.
    liveGroupRef.current?.setAttribute(
      "clip-path",
      startPage != null ? `url(#${clipId}p${startPage})` : "none",
    );
    const live = livePathRef.current;
    if (live) {
      if (tool === "fountain") {
        live.setAttribute("fill", inkColor);
        live.setAttribute("stroke", "none");
        live.setAttribute("stroke-width", "0");
        live.setAttribute("fill-opacity", "1");
      } else {
        live.setAttribute("fill", "none");
        live.setAttribute("stroke", tool === "tape" ? tapeColor : inkColor);
        live.setAttribute("stroke-width", String(previewWidthPx));
        live.setAttribute("stroke-opacity", tool === "highlighter" ? "0.35" : "1");
      }
    }
    paintPreview(
      tool === "fountain"
        ? fountainOutline([host], strokeRef.current.pressures, previewWidthPx)
        : toPath([host]),
    ); // imperative: the dot shows without a re-render
  };

  const handleMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const stroke = strokeRef.current;
    // Not our stroke: either a navigating finger (hand it back — the surface tracks which
    // pointers it took at `onNavDown`, so a pen HOVER moving over the sheet is ignored there
    // rather than being mistaken for a drag) or a stray pointer we already swallowed.
    if (!stroke || stroke.pointerId !== e.pointerId) {
      if (!stroke) onNavMove?.(e);
      return;
    }
    const host = toHost(e);
    if (!host) return;
    // The CAPTURED tool, not the prop — the stroke keeps the identity it started with even if a
    // palette tap lands mid-line (see `strokeRef.tool`).
    if (stroke.tool === "eraser") {
      eraseAt(host);
      return;
    }
    stroke.points.push(host);
    stroke.pressures.push(pressureOf(e));
    // Rebuild the whole path (Catmull-Rom needs neighbours, so it is not truly incremental) but
    // write it straight to the DOM — no setState, so no re-render, so no dropped frames and no
    // pointercancel. This is the core of the mid-stroke fix. Straight tape previews as its two
    // endpoints (press to wherever the pen is now); the fountain as its live filled outline.
    if (stroke.tool === "fountain") {
      paintPreview(fountainOutline(stroke.points, stroke.pressures, stroke.previewWidthPx));
    } else if (stroke.tool === "tape" && stroke.straight) {
      paintPreview(toPath([stroke.points[0], host]));
    } else {
      paintPreview(toPath(stroke.points));
    }
  };

  /**
   * Throw the live stroke away WITHOUT committing it, and hand navigation straight back.
   *
   * Its only caller is the second finger of a pinch (`secondFingerNavigates`), where the "stroke"
   * is the dot or flick the first finger laid down in the moment before its partner landed. Every
   * other end-of-stroke path here deliberately COMMITS, `pointercancel` included, because silently
   * losing ink the user drew is the failure class this whole layer exists to fix. This is the one
   * exception, and it is one because the alternative is a stray mark after every single zoom.
   */
  const abandonStroke = () => {
    strokeRef.current = null;
    freezeRaisedRef.current = false;
    onStrokeActiveChange?.(false, false);
    paintPreview("");
  };

  /**
   * Finish a stroke: release the navigation freeze, clear the live preview, and commit the ink.
   * Factored out of the up handler so the down handler's dropped-pointerup RECOVERY (see
   * `handleDown`) can finish a stale stroke the same way before starting the next one — the ink
   * already on the glass must be kept, not silently lost.
   */
  const endStroke = (stroke: LiveStroke) => {
    strokeRef.current = null;
    freezeRaisedRef.current = false;
    onStrokeActiveChange?.(false, stroke.byPen); // stroke over — hand navigation back to the finger
    paintPreview(""); // clear the live path; the committed mark (if any) renders below
    const first = stroke.points[0];
    if (!first) return;
    // TAPE — an opaque cover-up strip, `PdfReader`'s commit kept: straight tape is exactly its
    // press and release points, freeform is simplified like ink. Page-local by construction (the
    // raster surface captures per page), so it commits whole to its STARTING page — the page clip
    // hides any drift — and it needs a stable page, so a surface without frozen pages skips it.
    // The stroke's CAPTURED identity — never the live props (see `strokeRef.tool`).
    const sTool = stroke.tool;
    if (sTool === "tape") {
      if (!framePages) return;
      const pp = toPagePoint(first);
      if (!pp) return;
      const pw = geometry.pageSizePx.width;
      const ph = geometry.pageSizePx.height;
      if (!(pw > 0) || !(ph > 0)) return;
      const rel = (q: MarkPt): MarkPt => ({ x: (q.x - first.x) / pw, y: (q.y - first.y) / ph });
      const raw = stroke.straight ? [first, stroke.points[stroke.points.length - 1]] : stroke.points;
      const pts = stroke.straight ? raw.map(rel) : simplify(raw.map(rel), PIXEL_INK_SIMPLIFY_TOLERANCE);
      if (pts.length === 0) return;
      onAdd({
        kind: "tape",
        id: newId(),
        anchor: { kind: "pixel", page: pp.page, x: pp.x / pw, y: pp.y / ph },
        layer,
        at: Date.now(),
        points: pts,
        color: tapeColor,
        straight: stroke.straight,
        width: (TAPE_WIDTH_STAFF_SPACES * staffSpacePxAt(geometry, pp.page) * inkWidthScale) / pw,
      });
      return;
    }
    if (sTool !== "pen" && sTool !== "highlighter" && sTool !== "fountain") return;

    // On a FROZEN engraving, freehand ink is anchored to the PAGE, not a measure: a stroke over
    // several systems (or across a page turn) is split at the seams and stored on its own page,
    // so it is never clipped to one barline's page the way a region anchor is, and it survives
    // zoom exactly because the page does not reflow. `framePages` says this surface qualifies;
    // page-break edits (the only thing that would move a frozen page) are locked once ink exists.
    if (framePages) {
      // FOUNTAIN — points AND pressures simplified in lockstep (`simplifyStroke`), then stored
      // page-local to the starting page exactly like the raster surface (whose per-page capture
      // cannot split either); the page clip hides any drift across a seam. Splitting would mean
      // carrying pressures through `splitStrokeToPixelInk` for a stroke style meant for short
      // expressive marks, not phrase-length lines.
      if (sTool === "fountain") {
        const pp = toPagePoint(first);
        if (!pp) return;
        const pw = geometry.pageSizePx.width;
        const ph = geometry.pageSizePx.height;
        if (!(pw > 0) || !(ph > 0)) return;
        const sim = simplifyStroke(
          stroke.points.map((q) => ({ x: (q.x - first.x) / pw, y: (q.y - first.y) / ph })),
          stroke.pressures,
          PIXEL_INK_SIMPLIFY_TOLERANCE,
        );
        if (sim.points.length === 0) return;
        onAdd({
          kind: "ink",
          id: newId(),
          tool: "fountain",
          anchor: { kind: "pixel", page: pp.page, x: pp.x / pw, y: pp.y / ph },
          layer,
          at: Date.now(),
          points: sim.points,
          pressures: sim.pressures,
          color: inkColor,
          width:
            (INK_WIDTH_STAFF_SPACES.fountain * staffSpacePxAt(geometry, pp.page) * inkWidthScale) /
            pw,
        });
        return;
      }
      const segments = splitStrokeToPixelInk(stroke.points, geometry);
      if (segments.length > 0) {
        for (const seg of segments) {
          const points = simplify(seg.points, PIXEL_INK_SIMPLIFY_TOLERANCE);
          if (points.length === 0) continue;
          // Same visible weight as the region path — a staff-space width expressed as a fraction of
          // the page, which `drawMarks` multiplies back by the page width to the same pixels. Per
          // SEGMENT (its own `seg.page`), so on the per-page reader a run that crossed onto a
          // bigger-note page is stored a shade heavier to match that page — the scalar staff space
          // on the single-engraving reader makes every segment identical, exactly as before.
          const widthFraction =
            (INK_WIDTH_STAFF_SPACES[sTool] * staffSpacePxAt(geometry, seg.page) * inkWidthScale) /
            geometry.pageSizePx.width;
          onAdd({
            kind: "ink",
            id: newId(),
            anchor: { kind: "pixel", page: seg.page, x: seg.anchor.x, y: seg.anchor.y },
            layer,
            at: Date.now(),
            tool: sTool,
            points,
            color: inkColor,
            width: widthFraction,
          });
        }
        return;
      }
      // The stroke touched no page (drawn entirely in a gap) — fall through to a region anchor.
    }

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
      tool: sTool,
      points,
      color: inkColor,
      width: INK_WIDTH_STAFF_SPACES[sTool] * inkWidthScale,
    });
  };

  const handleUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const stroke = strokeRef.current;
    // Any pointer that is not the stroke's own is handed back — INCLUDING while a stroke is
    // live. An earlier version forwarded only when no stroke existed, which lost exactly the
    // release that matters most: the ordinary way to write on a tablet is palm down first,
    // then pen, and when that palm lifts (or iOS palm-rejection cancels it) mid-line its `up`
    // arrives here with a stroke in flight. The surface tracks navigation by pointer id and
    // ignores ids it never took, so forwarding unconditionally is safe; NOT forwarding
    // stranded the surface's drag state with page snapping suspended.
    if (!stroke || stroke.pointerId !== e.pointerId) {
      onNavUp?.(e);
      return;
    }
    endStroke(stroke);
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
  /**
   * Disarming the tool mid-stroke has to lift the surface's navigation freeze too.
   *
   * Going non-interactive sets `pointerEvents: none` and drops every handler, so the pointer's
   * eventual `up`/`cancel` is never delivered here and `handleUp` — the only other place that
   * lowers the freeze — never runs. The component does NOT unmount, so the unmount cleanup
   * above does not cover it either. Without this the surface stays frozen for the rest of the
   * mount: on the reader that means press-and-hold to grab the playback line silently stops
   * working, with no visible cause and no way back short of leaving the score.
   *
   * Reachable with one hand: start a stroke with a finger (a device with no Pencil, where the
   * finger draws) and tap ✋ Read on the tool bar with another — the bar is outside this
   * overlay, so it takes the tap while the stroke is still down.
   */
  useEffect(() => {
    if (interactive || !freezeRaisedRef.current) return;
    strokeRef.current = null;
    freezeRaisedRef.current = false;
    strokeActiveCbRef.current?.(false, false);
  }, [interactive]);

  return (
    <svg
      ref={svgRef}
      // Named so a reader can FIND this layer without knowing how its own DOM is arranged. The
      // score readers keep ONE overlay spanning every page (a stroke may cross a page seam, so the
      // drawing surface cannot be cut up per page), which means a clone of a page carries the
      // engraving and none of the player's marks — see `pageFlip.decoratePage`, which puts them
      // back on the turning leaf.
      className="mark-overlay"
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
      <defs>
        {/* One clip per page, not one union: a mark is clipped to ITS OWN page (PdfReader's
            per-page SVGs do this by construction), so an unsplit tape/fountain overhang can
            never paint onto the neighbouring page — it is stored page-local, and on a relayout
            that overhang would move nonsensically relative to the next page's music. */}
        {geometry.pageOrigins.map((o, i) => (
          <clipPath key={i} id={`${clipId}p${i}`}>
            <rect
              x={o.x}
              y={o.y}
              width={geometry.pageSizePx.width}
              height={geometry.pageSizePx.height}
            />
          </clipPath>
        ))}
      </defs>
      {/* Marks grouped by page purely to share the page's clip — pages are disjoint rects, so
          cross-page paint order cannot matter, and within a page the document order is kept. */}
      {geometry.pageOrigins.map((_, pageIdx) => (
        <g key={pageIdx} clipPath={`url(#${clipId}p${pageIdx})`}>
      {drawn.filter((d) => d.page === pageIdx).map((d) =>
        d.kind === "ink" ? (
          d.fill ? (
            // A fountain stroke: a closed variable-width outline, FILLED (see `DrawnInk.fill`).
            <path key={d.id} d={d.d} fill={d.color} stroke="none" />
          ) : (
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
          )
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
        </g>
      ))}
      {/* The live stroke, drawn IMPERATIVELY: `d` AND every presentation attribute (fill/stroke/
          width/opacity — they now differ per tool, the fountain being a filled outline) are
          written via `setAttribute` at stroke start and per pointermove (see `livePathRef` and
          `handleDown`), so a stroke costs zero React renders, the element is never remounted
          mid-line, and React never fights the imperative writes — nothing here is
          React-controlled beyond the constant line joins. Its group's clip is pointed at the
          stroke's STARTING page per stroke (see `liveGroupRef`). */}
      <g ref={liveGroupRef}>
        <path ref={livePathRef} strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}
