import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { impactMedium } from "../../ui/haptics.ts";
import { CheckIcon, ScissorsIcon } from "../../ui/icons.tsx";
import { mouseShouldDrag, touchIntent } from "../dragToFolder.ts";
import { type ExportPlanPage, type PageCrop } from "../annot/exportPdf.ts";
import { CropEditor } from "./CropEditor.tsx";
import { ORGANIZER_DRAG, carriedOrigin, edgeScrollStep, type LiftFrame } from "./pageOrganizerDrag.ts";
import { movedBy, organizerBack, tileKeyAction } from "./pageOrganizerKeys.ts";
import { useBackButton } from "../../ui/hardwareBack.ts";
import { useTf } from "../../i18n.ts";

/**
 * One page of a composed document: a SOURCE page in the original (1-based), optionally cropped
 * to a normalised sub-rectangle. The organizer's output; `exportAnnotatedPdf` consumes it.
 */
export type PageOp = ExportPlanPage;

interface Item {
  /** Stable identity across reorder/duplicate — NOT the source page, which can repeat. */
  key: string;
  src: number;
  crop?: PageCrop;
  /** False on the clean half of a duplicate made "without annotations" — see `duplicate`. */
  marks?: boolean;
}

/** The page being carried: which one, and how big its tile was when it lifted. */
interface Carry {
  key: string;
  width: number;
  height: number;
}

/** The in-flight press on a tile, from pointerdown until the finger lets go. */
interface Press {
  key: string;
  el: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  touch: boolean;
  lifted: boolean;
  liftTimer: number | null;
}

/** Cache key for one tile: the same page is a different picture cropped, or without its marks. */
function thumbKey(src: number, crop: PageCrop | undefined, marks: boolean): string {
  const c = crop ? `${crop.x.toFixed(3)},${crop.y.toFixed(3)},${crop.w.toFixed(3)},${crop.h.toFixed(3)}` : "full";
  return `${marks ? "marked" : "clean"}:${src}:${c}`;
}

const identityItems = (pageCount: number): Item[] =>
  Array.from({ length: pageCount }, (_, i) => ({ key: `p${i + 1}`, src: i + 1 }));

/** "1 page" / "{n} pages" through the caller's tf: a count assembled in a template is
 * one text node no dictionary key equals, so the header read English in every locale. */
const pages = (n: number, tf: (t: string, p: Record<string, number>) => string): string =>
  n === 1 ? "1 page" : tf("{n} pages", { n });

/**
 * The page organizer — where a scan's PAGES are arranged.
 *
 * WHAT IT IS: a gallery of the sheet as the reader shows it. Hold a tile to drag it into a new
 * order; press Select to choose tiles and Duplicate, Delete or Crop them. It is an EDITOR and
 * nothing else: there is no export here (that is the reader's own "Export PDF…", which exports
 * the sheet as arranged) and no permanent buttons along the bottom. Done is the way out, and
 * Done with changes pending asks the one question that matters — keep them on this sheet, keep
 * them as a copy, or throw them away.
 *
 * SELECTING IS A MODE, not the resting state. Browsing the pages and dragging them should not
 * turn every stray tap into a tick, and the actions that need a selection only appear once
 * there can be one. Cancel drops the selection; every action ends it.
 *
 * THE TILES CARRY THE MARKS. They are rendered through the same `drawMarksOnPage` the export
 * uses, so a tile is a small picture of the page with what is written on it.
 *
 * IT FOLLOWS THE SHEET. `pageCount` is the sheet's current page count; when the sheet changes
 * underneath an open organizer (Restore original rebuilds it), the gallery is re-based on the
 * new pages rather than left showing a document that no longer exists.
 *
 * Reorder is a hand-rolled pointer gesture (HTML5 drag-and-drop does not fire in WKWebView),
 * built the same way as the Library grid's (useFolderDrag):
 *   • Touch — press-and-hold a page to lift it (a firm haptic confirms). Moving before the
 *     hold fires means the user is scrolling the gallery, so the lift is abandoned and the
 *     gallery scrolls as normal. Once lifted, a non-passive `touchmove` handler blocks the
 *     scroll for the rest of the drag.
 *   • Mouse / pen — press and move; a small travel starts the drag straight away.
 *   • Keyboard / switch — a tile is focusable, Enter or Space selects it, and Ctrl/Cmd/Alt with
 *     an arrow moves it one slot. A drag has no keyboard equivalent, and without this the whole
 *     gallery — every select, duplicate, crop, delete and reorder — was reachable only by
 *     pointer. See `pageOrganizerKeys.ts`.
 * The lifted page is carried under the finger: a same-size copy (`Carry` + `LiftFrame`)
 * rises off the grid exactly where the tile was and follows the pointer 1:1, positioned by
 * direct transform writes so a 60 Hz drag never re-renders the gallery. Its tile stays behind
 * as a dim slot, and dragging the copy over a neighbour live-reorders so the slot keeps up with
 * the finger. Carrying the page into the gallery's top or bottom band auto-scrolls it, so a
 * long score can be re-sorted across the fold in one gesture.
 */
export function PageOrganizer({
  pageCount,
  markedPages,
  renderThumb,
  renderPreview,
  arranged = false,
  onSaveCopy,
  onApply,
  onRestoreOriginal,
  onClose,
}: {
  /** How many pages the sheet currently shows. Changing it re-bases the gallery. */
  pageCount: number;
  /** 1-based pages (of the sheet as shown) carrying at least one mark — decides whether a
   *  duplicate needs the "with or without annotations?" question. */
  markedPages: ReadonlySet<number>;
  /** A thumbnail of page `n` (of the sheet as shown), cut to `crop`, marks drawn when `marks`. */
  renderThumb: (n: number, crop: PageCrop | undefined, marks: boolean) => Promise<string | null>;
  /** A larger picture of page `n`, for the crop editor. */
  renderPreview: (n: number) => Promise<string | null>;
  /** Whether this sheet is ALREADY arranged — the gallery is then the arrangement, not the scan. */
  arranged?: boolean;
  /** Keep the arrangement as a NEW Library document. Resolves with a status line, throws on failure. */
  onSaveCopy: (plan: PageOp[], onProgress: (done: number, total: number) => void) => Promise<string>;
  /** Keep the arrangement for this sheet itself. Synchronous: no file is written (see
   *  `reader/pagePlan.ts`), so it either takes effect or reports why not. */
  onApply: (plan: PageOp[]) => string;
  /** Drop the arrangement entirely — the scan as it came in. Only offered when there is one. */
  onRestoreOriginal: () => string;
  onClose: () => void;
}) {
  const tf = useTf();
  const [items, setItems] = useState<Item[]>(() => identityItems(pageCount));
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const [carry, setCarry] = useState<Carry | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** A copy being written — the one output here that takes time. */
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [cropping, setCropping] = useState(false);
  /** Whether the "duplicate with or without your annotations?" chooser is up. */
  const [duplicating, setDuplicating] = useState(false);
  /** Whether the "Save changes?" sheet is up — Done, with something to decide. */
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const keySeq = useRef(pageCount + 1);
  /** Tiles already attempted (page + crop + mode), so a paused sweep resumes instead of starting over. */
  const attempted = useRef<Set<string>>(new Set());
  /** The page count the gallery was last built from — see the re-base effect. */
  const basedOn = useRef(pageCount);

  // Gesture state lives in refs: the document-level listeners are installed once per press
  // and must always see the live gesture without re-subscribing on every render.
  const press = useRef<Press | null>(null);
  const carryKey = useRef<string | null>(null);
  const frame = useRef<LiftFrame | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const orderChanged = useRef(false);
  const edgeLoop = useRef(0);
  const gridEl = useRef<HTMLDivElement | null>(null);
  const ghostEl = useRef<HTMLDivElement | null>(null);

  const changed =
    items.length !== pageCount || items.some((it, i) => it.src !== i + 1 || !!it.crop || it.marks === false);
  const selCount = selected.size;
  const allSelected = items.length > 0 && selCount === items.length;
  /** Whether anything ticked actually HAS markings — the duplicate chooser is noise otherwise. */
  const selectedMarked = items.some((it) => selected.has(it.key) && markedPages.has(it.src) && it.marks !== false);
  /** Whether THIS tile is drawn with its marks. */
  const itemMarks = (it: Item): boolean => it.marks !== false;

  /**
   * Start over from the sheet as it now is.
   *
   * Used when the sheet changes underneath the gallery (Restore original rebuilds the reader
   * with the original pages while this stays open). Every tile is a picture of a page of the
   * OLD sheet, so the pictures go too — they are re-rendered against the new one.
   */
  const rebase = (count: number): void => {
    basedOn.current = count;
    setItems(identityItems(count));
    keySeq.current = count + 1;
    attempted.current = new Set();
    setThumbs(new Map());
    setSelecting(false);
    setSelected(new Set());
  };
  useEffect(() => {
    if (basedOn.current !== pageCount) rebase(pageCount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageCount]);

  /**
   * One thumbnail per distinct (page, crop, mode), in gallery order, one at a time — the render
   * fn already serialises through the reader's per-page queue, and asking for forty at once
   * would fight the reader for the same pdf.js page objects. A duplicate shares its source's
   * picture. Tiles show their page number until their picture lands.
   *
   * IT STANDS DOWN WHILE A COPY IS WRITTEN. Both go through pdf.js on the one main thread, and
   * the copy is the thing the user is now waiting on. Depending on `busy` cancels the sweep on
   * the way in and resumes it — from where it stopped — afterwards.
   */
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    void (async () => {
      for (const it of items) {
        if (cancelled) return;
        const key = thumbKey(it.src, it.crop, itemMarks(it));
        if (attempted.current.has(key)) continue;
        const url = await renderThumb(it.src, it.crop, itemMarks(it));
        // Marked attempted only once the answer is in hand: a page cancelled mid-render has
        // nothing to show, and must be retried by the resume rather than skipped for good.
        if (cancelled) return;
        attempted.current.add(key);
        if (url) setThumbs((prev) => new Map(prev).set(key, url));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, busy]);

  // --- selection ---------------------------------------------------------------

  const startSelect = (): void => {
    setSelected(new Set());
    setSelecting(true);
    setStatus(null);
  };

  const endSelect = (): void => {
    setSelecting(false);
    setSelected(new Set());
  };

  const toggleSelect = (key: string): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /** Live insertion-reorder: move the carried page to wherever `overKey` sits. */
  const moveOver = (key: string, overKey: string): void => {
    if (key === overKey) return;
    setItems((prev) => {
      const from = prev.findIndex((i) => i.key === key);
      const to = prev.findIndex((i) => i.key === overKey);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved as Item);
      orderChanged.current = true;
      return next;
    });
  };

  // --- the carried page ------------------------------------------------------------------

  /** Put the carried page under the finger. Direct style write: no render per move. */
  const applyGhost = (): void => {
    const el = ghostEl.current;
    const f = frame.current;
    if (!el || !f) return;
    const { left, top } = carriedOrigin(f, pointer.current.x, pointer.current.y);
    el.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  };

  const setGhostRef = (node: HTMLDivElement | null): void => {
    ghostEl.current = node;
    if (!node) return;
    applyGhost();
    // The page pops up off the grid: scale + shadow animate on the face, never on the carried
    // box itself — a transition there would trail the finger.
    const face = node.firstElementChild as HTMLElement | null;
    if (face && typeof face.animate === "function") {
      face.animate(
        [
          { transform: "scale(1)", boxShadow: "0 0 0 rgba(0,0,0,0)" },
          { transform: `scale(${ORGANIZER_DRAG.SCALE})`, boxShadow: ghostFaceStyle.boxShadow as string },
        ],
        { duration: 140, easing: "ease-out" },
      );
    }
  };

  /** Which tile is under the finger? The carried copy is pointer-transparent, so the hit-test
   *  sees the gallery beneath it; hovering a neighbour moves the slot there. */
  const aim = (): void => {
    const key = carryKey.current;
    if (!key) return;
    const hit = document.elementFromPoint(pointer.current.x, pointer.current.y);
    const tile = hit?.closest?.("[data-pkey]") as HTMLElement | null;
    const overKey = tile?.dataset.pkey;
    if (overKey) moveOver(key, overKey);
  };

  // While a page is carried, nudge the gallery whenever the finger sits in an edge band — a
  // parked finger fires no pointermove, so this runs per frame, and re-aims after every nudge
  // because the tiles have moved under the (fixed-position) carried page.
  const edgeTick = (): void => {
    edgeLoop.current = 0;
    if (!carryKey.current) return;
    const grid = gridEl.current;
    if (grid) {
      const r = grid.getBoundingClientRect();
      const step = edgeScrollStep(pointer.current.y, r.top, r.bottom);
      if (step !== 0) {
        const before = grid.scrollTop;
        grid.scrollTop = before + step;
        if (grid.scrollTop !== before) aim();
      }
    }
    edgeLoop.current = requestAnimationFrame(edgeTick);
  };

  // --- the gesture ----------------------------------------------------------------------

  // Latest handler bodies, re-assigned every render so they see fresh closures…
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onEndRef = useRef<(e: PointerEvent) => void>(() => {});
  const onTouchMoveRef = useRef<(e: TouchEvent) => void>(() => {});
  // …behind stable wrappers, so add- and removeEventListener always pair up.
  const moveHandler = useRef((e: PointerEvent) => onMoveRef.current(e)).current;
  const endHandler = useRef((e: PointerEvent) => onEndRef.current(e)).current;
  const touchHandler = useRef((e: TouchEvent) => onTouchMoveRef.current(e)).current;

  /** Tear down the gesture (lifted or not) and put the carried page back down. */
  const cleanup = (): void => {
    const p = press.current;
    if (p?.liftTimer != null) window.clearTimeout(p.liftTimer);
    press.current = null;
    document.removeEventListener("pointermove", moveHandler);
    document.removeEventListener("pointerup", endHandler);
    document.removeEventListener("pointercancel", endHandler);
    document.removeEventListener("touchmove", touchHandler);
    if (edgeLoop.current) cancelAnimationFrame(edgeLoop.current);
    edgeLoop.current = 0;
    carryKey.current = null;
    frame.current = null;
    setCarry(null);
  };
  const cleanupRef = useRef(cleanup);
  cleanupRef.current = cleanup;
  // Drop the listeners (and the carried page) if the organizer closes mid-gesture.
  useEffect(() => () => cleanupRef.current(), []);

  /** Promote the pending press into a carry: the tile rises where it is, under the finger. */
  const lift = (): void => {
    const p = press.current;
    if (!p || p.lifted) return;
    if (p.liftTimer != null) window.clearTimeout(p.liftTimer);
    p.liftTimer = null;
    p.lifted = true;
    const r = p.el.getBoundingClientRect();
    frame.current = {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      grabX: pointer.current.x,
      grabY: pointer.current.y,
    };
    orderChanged.current = false;
    carryKey.current = p.key;
    impactMedium();
    setCarry({ key: p.key, width: r.width, height: r.height });
    edgeLoop.current = requestAnimationFrame(edgeTick);
  };

  onTouchMoveRef.current = (e: TouchEvent) => {
    // Once a page is lifted, swallow scrolling for the rest of the drag. Before that, let the
    // gallery scroll normally (the move is disambiguated in onMove).
    if (press.current?.lifted) e.preventDefault();
  };

  onMoveRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!p.lifted) {
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (p.touch) {
        if (touchIntent(dx, dy) === "scroll") cleanup(); // it's a scroll — let go of the page
        return; // otherwise keep waiting for the hold timer
      }
      if (mouseShouldDrag(dx, dy)) lift();
      if (!press.current?.lifted) return;
    }
    applyGhost();
    aim();
  };

  onEndRef.current = (e: PointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointerId) return;
    if (p.lifted) {
      if (e.type === "pointerup" && orderChanged.current) impactMedium(); // set down somewhere new
      // A mouse drag also synthesizes a click on whatever the pointer lifted from; swallow it
      // so the drop doesn't also toggle that page's selection. It arrives in the same task as
      // this pointerup (a touch drag never sends one once its touchmove was blocked), so the
      // window only has to outlast that — kept short so the NEXT deliberate tap isn't eaten.
      const swallow = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
        document.removeEventListener("click", swallow, true);
      };
      document.addEventListener("click", swallow, true);
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 150);
    }
    cleanup();
  };

  const onTilePointerDown = (e: ReactPointerEvent, key: string): void => {
    if (busy || press.current) return; // one gesture at a time; ignore extra fingers
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const touch = e.pointerType === "touch";
    pointer.current = { x: e.clientX, y: e.clientY };
    press.current = {
      key,
      el: e.currentTarget as HTMLElement,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      touch,
      lifted: false,
      liftTimer: null,
    };
    document.addEventListener("pointermove", moveHandler);
    document.addEventListener("pointerup", endHandler);
    document.addEventListener("pointercancel", endHandler);
    document.addEventListener("touchmove", touchHandler, { passive: false });
    // Touch: press-hold to lift; a quick tap (the hold never fires) is a select instead.
    if (touch) press.current.liftTimer = window.setTimeout(lift, ORGANIZER_DRAG.LIFT_MS);
  };

  /** A plain tap only means something while selecting — browsing must not tick pages by accident. */
  const onTileClick = (key: string): void => {
    if (selecting) toggleSelect(key);
  };

  /**
   * The gallery from a keyboard, Full Keyboard Access or a switch — which cannot press-and-hold,
   * so without this every page action here is pointer-only (see `pageOrganizerKeys`).
   *
   * Enter/Space on a focused tile also STARTS selecting, unlike a tap. A stray tap while
   * browsing is easy and must not tick a page; a deliberate press on the tile you have just
   * focused is not, and the alternative is a user who never finds the header's Select button
   * being unable to duplicate, crop or delete anything at all.
   *
   * Ctrl/Cmd/Alt + arrow moves the focused page one slot — the drag taken one step at a time.
   * The tile keeps its React key, so the browser carries focus along with the moved node and
   * the next press continues from where the page now is.
   */
  const onTileKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, key: string): void => {
    if (busy) return;
    const action = tileKeyAction(e);
    if (!action) return;
    e.preventDefault(); // Space would scroll the gallery; the arrows would scroll it twice
    if (action === "activate") {
      if (!selecting) setSelecting(true);
      toggleSelect(key);
      setStatus(null);
      return;
    }
    const from = items.findIndex((it) => it.key === key);
    const next = movedBy(items, from, action === "moveBack" ? -1 : 1);
    if (!next) return; // already at the end of the run — nothing moved
    orderChanged.current = true;
    impactMedium(); // the same confirmation a drop gives
    setItems(next);
  };

  // --- page surgery ----------------------------------------------------------------

  /**
   * Copy every selected page, each new one straight after its original.
   *
   * `withMarks` is the choice the player is asked for whenever a selected page HAS markings,
   * because "duplicate this page" is two different requests. Keeping the ink gives a second
   * copy of the page as it stands — the same bowings, twice. Dropping it gives a clean copy
   * of the same music, which is what you want when the point of the duplicate is to try a
   * different fingering on the same passage without losing the one you already wrote. The
   * flag rides on the NEW page only: the original always keeps what is on it.
   */
  const duplicate = (withMarks: boolean): void => {
    if (selected.size === 0) return;
    setItems((prev) => {
      const next: Item[] = [];
      for (const it of prev) {
        next.push(it);
        if (selected.has(it.key)) {
          const copy: Item = { ...it, key: `d${keySeq.current++}` };
          if (!withMarks) copy.marks = false;
          next.push(copy);
        }
      }
      return next;
    });
    setDuplicating(false);
    endSelect();
  };

  /** Duplicate — asking first, but only when there is ink to ask about. */
  const duplicateSelected = (): void => {
    if (selected.size === 0) return;
    if (selectedMarked) setDuplicating(true);
    else duplicate(true); // nothing written on any of them: the two answers are the same page
  };

  const deleteSelected = (): void => {
    if (selected.size === 0) return;
    if (selected.size >= items.length) {
      setStatus("Keep at least one page."); // never leave an empty document
      return;
    }
    setItems((prev) => prev.filter((it) => !selected.has(it.key)));
    endSelect();
  };

  /** The crop editor's answer: the rectangle onto every selected page, or the crop removed. */
  const applyCrop = (crop: PageCrop | undefined): void => {
    setItems((prev) =>
      prev.map((it) => {
        if (!selected.has(it.key)) return it;
        const { crop: _old, ...rest } = it;
        return crop ? { ...rest, crop } : rest;
      }),
    );
    setCropping(false);
    endSelect();
  };

  const reset = (): void => {
    setItems(identityItems(pageCount));
    keySeq.current = pageCount + 1;
    endSelect();
    setStatus(null);
  };

  const plan = (): PageOp[] =>
    items.map((it) => {
      const p: PageOp = { src: it.src };
      if (it.crop) p.crop = it.crop;
      if (it.marks === false) p.marks = false;
      return p;
    });

  // --- leaving -----------------------------------------------------------------------

  /** Done: nothing pending closes straight away; changes pending ask what to do with them. */
  const done = (): void => {
    if (changed) {
      setCloseError(null);
      setClosing(true);
    } else onClose();
  };

  // Android Back, decided in `organizerBack`: through the save sheet, never past it.
  useBackButton(() => {
    switch (organizerBack(!!busy, closing, changed)) {
      case "hold":
        return;
      case "keepEditing":
        setClosing(false);
        return;
      default:
        done();
    }
  });

  /** "Save": this sheet opens with these pages from now on. Synchronous, then gone. */
  const saveToSheet = (): void => {
    onApply(plan());
    onClose();
  };

  /** "Save as a copy": a new Library document, this sheet untouched. */
  const saveAsCopy = async (): Promise<void> => {
    if (busy) return;
    setCloseError(null);
    setBusy({ done: 0, total: items.length });
    try {
      await onSaveCopy(plan(), (done, total) => setBusy({ done, total }));
      onClose();
    } catch (err) {
      setCloseError(err instanceof Error ? `Couldn’t save the copy: ${err.message}` : "Couldn’t save the copy");
    } finally {
      setBusy(null);
    }
  };

  /** Put the sheet back to the pages as they were scanned. The gallery re-bases via `pageCount`. */
  const restore = (): void => {
    setStatus(onRestoreOriginal());
    endSelect();
  };

  const firstSelected = items.find((it) => selected.has(it.key));
  const carriedIdx = carry ? items.findIndex((it) => it.key === carry.key) : -1;
  const carried = carriedIdx >= 0 ? items[carriedIdx] : null;
  const carriedUrl = carried ? thumbs.get(thumbKey(carried.src, carried.crop, itemMarks(carried))) : undefined;
  // The bar along the bottom exists only while it has something to say.
  const barContent = selecting ? "select" : changed ? "reset" : arranged ? "restore" : null;

  return createPortal(
    // A modal sheet, and announced as one: it is portalled into document.body over
    // the reader, so without this everything it covers stays swipeable underneath.
    <div style={sheetStyle} role="dialog" aria-modal="true" aria-label="Organize pages">
      <div style={headerStyle}>
        {selecting ? (
          <>
            <button style={ghostBtnStyle} onClick={endSelect} disabled={!!busy} aria-label="Stop selecting">
              Cancel
            </button>
            <span style={headerTitleStyle}>{selCount} selected</span>
            <button
              style={ghostBtnStyle}
              disabled={!!busy}
              onClick={() => setSelected(allSelected ? new Set() : new Set(items.map((it) => it.key)))}
            >
              {allSelected ? "None" : "All"}
            </button>
          </>
        ) : (
          <>
            <button style={ghostBtnStyle} onClick={done} disabled={!!busy} aria-label="Done">
              Done
            </button>
            <span style={headerTitleStyle}>Organize pages</span>
            <span style={headerHintStyle}>{pages(items.length, tf)}</span>
            <button style={ghostBtnStyle} onClick={startSelect} disabled={!!busy} aria-label="Select pages">
              Select
            </button>
          </>
        )}
      </div>

      <p style={tipStyle}>
        {selecting ? "Tap pages to choose them." : "Hold a page to drag it. Tap Select to choose pages."}
      </p>

      <div ref={gridEl} style={gridStyle}>
        {items.map((it, idx) => {
          const url = thumbs.get(thumbKey(it.src, it.crop, itemMarks(it)));
          const isSel = selected.has(it.key);
          const isCarried = carry?.key === it.key;
          return (
            <div
              key={it.key}
              data-pkey={it.key}
              role="button"
              // Focusable, so Tab reaches the pages themselves rather than skipping from the
              // header to the action bar — without it every page action here is pointer-only.
              tabIndex={0}
              aria-label={tf("Page {n}", { n: idx + 1 })}
              aria-pressed={selecting ? isSel : undefined}
              style={tileStyle(isSel, isCarried)}
              onPointerDown={(e) => onTilePointerDown(e, it.key)}
              onKeyDown={(e) => onTileKeyDown(e, it.key)}
              onClick={() => onTileClick(it.key)}
            >
              {url ? (
                <img src={url} alt="" style={tileImgStyle} draggable={false} />
              ) : (
                <span style={tilePlaceholderStyle}>p.{it.src}</span>
              )}
              <span style={tileBadgeStyle}>{idx + 1}</span>
              {it.crop && (
                <span style={tileCropStyle} aria-label="cropped">
                  <ScissorsIcon size={12} />
                </span>
              )}
              {selecting && (
                <span style={tileCheckStyle(isSel)}>{isSel && <CheckIcon size={14} strokeWidth={2.6} />}</span>
              )}
            </div>
          );
        })}
      </div>

      {carry && carried && (
        // The page under the finger. Positioned by `applyGhost`; pointer-transparent so the
        // hit-test underneath still finds the gallery's tiles.
        <div
          ref={setGhostRef}
          data-carry={carry.key}
          style={ghostStyle(carry.width, carry.height)}
          aria-hidden="true"
        >
          <div style={ghostFaceStyle}>
            {carriedUrl ? (
              <img src={carriedUrl} alt="" style={tileImgStyle} draggable={false} />
            ) : (
              <span style={tilePlaceholderStyle}>p.{carried.src}</span>
            )}
            <span style={tileBadgeStyle}>{carriedIdx + 1}</span>
          </div>
        </div>
      )}

      {barContent && (
        <div style={actionsStyle}>
          {barContent === "select" && (
            <>
              <button style={actionBtnStyle} disabled={selCount === 0 || !!busy} onClick={duplicateSelected}>
                Duplicate{selCount > 0 ? ` (${selCount})` : ""}
              </button>
              <button style={actionBtnStyle} disabled={selCount === 0 || !!busy} onClick={deleteSelected}>
                Delete{selCount > 0 ? ` (${selCount})` : ""}
              </button>
              <button style={actionBtnStyle} disabled={selCount === 0 || !!busy} onClick={() => setCropping(true)}>
                Crop{selCount > 0 ? ` (${selCount})` : ""}
              </button>
            </>
          )}
          {barContent === "reset" && (
            <button style={actionBtnStyle} disabled={!!busy} onClick={reset}>
              Reset
            </button>
          )}
          {barContent === "restore" && (
            <button style={actionBtnStyle} disabled={!!busy} onClick={restore}>
              Restore original
            </button>
          )}
        </div>
      )}

      {status && <p style={statusStyle}>{status}</p>}

      {/* Done with changes pending. Three honest outcomes, and a way back. "Save" changes
          nothing on disk — the arrangement is kept beside the scan and is reversible — so it
          needs no confirmation of its own; the question is only which of the three. */}
      {closing && (
        <>
          <div style={scrimStyle} onClick={() => !busy && setClosing(false)} />
          <div style={sheetPanelStyle} role="dialog" aria-label="Save changes">
            <div style={sheetHeadStyle}>
              <span style={sheetTitleStyle}>Save changes?</span>
              <span style={headerHintStyle}>{pages(items.length, tf)}</span>
            </div>
            <p style={optionHintStyle}>
              This sheet will open with these pages from now on. The scan itself is not changed, and
              you can restore the original pages at any time.
            </p>
            {closeError && <p style={errorStyle}>{closeError}</p>}
            <button style={sheetPrimaryStyle} disabled={!!busy} onClick={saveToSheet}>
              Save
            </button>
            <button style={sheetSecondaryStyle} disabled={!!busy} onClick={() => void saveAsCopy()}>
              {busy ? `Saving copy ${busy.done}/${busy.total}…` : "Save as a copy"}
            </button>
            <button style={sheetDestructiveStyle} disabled={!!busy} onClick={onClose}>
              Discard changes
            </button>
            <button style={sheetCancelStyle} disabled={!!busy} onClick={() => setClosing(false)}>
              Keep editing
            </button>
          </div>
        </>
      )}

      {/* "Duplicate this page" is two different requests when the page has ink on it, and only
          the player knows which — so ask, in the same bottom sheet. Never shown for pages with
          nothing written on them: there both answers are the same page. */}
      {duplicating && (
        <>
          <div style={scrimStyle} onClick={() => setDuplicating(false)} />
          <div style={sheetPanelStyle} role="dialog" aria-label="Duplicate pages">
            <div style={sheetHeadStyle}>
              <span style={sheetTitleStyle}>
                {selCount === 1 ? "Duplicate 1 page" : tf("Duplicate {n} pages", { n: selCount })}
              </span>
            </div>
            {/* One whole sentence per arm: the translator matches a text node exactly, and
                a sentence spliced from "This page has" + "your annotations on" + "it" has no
                word order a translation can follow. */}
            <p style={optionHintStyle}>
              {selCount === 1
                ? "This page has your annotations on it."
                : "These pages have your annotations on them."}{" "}
              Keep them on the copy, or start the copy clean?
            </p>
            <button style={sheetPrimaryStyle} onClick={() => duplicate(true)}>
              With annotations
            </button>
            <button style={sheetSecondaryStyle} onClick={() => duplicate(false)}>
              Without annotations
            </button>
            <button style={sheetCancelStyle} onClick={() => setDuplicating(false)}>
              Cancel
            </button>
          </div>
        </>
      )}

      {cropping && firstSelected && (
        <CropEditor
          page={firstSelected.src}
          count={selCount}
          initial={firstSelected.crop}
          renderPreview={renderPreview}
          onApply={applyCrop}
          onClose={() => setCropping(false)}
        />
      )}
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
const sheetStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "#1c1c1e",
  color: "#fff",
  display: "flex",
  flexDirection: "column",
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "10px 14px",
  borderBottom: "1px solid rgba(255,255,255,.1)",
};

const headerTitleStyle: CSSProperties = { flex: "1 1 auto", fontWeight: 600, fontSize: "1rem" };
const headerHintStyle: CSSProperties = { fontSize: "0.8125rem", color: "rgba(255,255,255,.5)" };
const tipStyle: CSSProperties = {
  margin: 0,
  padding: "8px 14px 0",
  fontSize: "0.75rem",
  color: "rgba(255,255,255,.45)",
};

const gridStyle: CSSProperties = {
  flex: "1 1 auto",
  overflowY: "auto",
  WebkitOverflowScrolling: "touch",
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))",
  gap: 12,
  padding: 14,
  touchAction: "pan-y",
  alignContent: "start",
};

/** A tile in the gallery. While it's being carried it stays behind as a dim slot — the
 *  page itself is the copy under the finger — so the slot marks where it will land. */
const tileStyle = (selected: boolean, carried: boolean): CSSProperties => ({
  position: "relative",
  aspectRatio: "3 / 4",
  borderRadius: 8,
  // `clip`, not `hidden`: the thumbnail still gets rounded off, but the tile stays a plain box
  // rather than a scroll container. As a scroll container its aspect-ratio height stopped
  // counting toward the grid's row sizing (both engines), so the rows shrank to fit the
  // gallery and the pages overlapped each other — and the drop hit-test with them.
  overflow: "clip",
  background: "#fff",
  border: selected ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.18)",
  opacity: carried ? 0.3 : 1,
  transition: "opacity .12s",
  cursor: "pointer",
  // Vertical pans stay native so a swipe on a thumbnail scrolls the gallery; once a page is
  // lifted the gesture's touchmove handler blocks the scroll instead.
  touchAction: "pan-y",
  userSelect: "none",
  WebkitUserSelect: "none",
  // The lift is a press-hold, which must not also summon iOS's image callout.
  WebkitTouchCallout: "none",
});

/** The carried page's box: fixed to the viewport, moved by `applyGhost`, and transparent
 *  to pointers so the gallery beneath is still what gets hit-tested. */
const ghostStyle = (width: number, height: number): CSSProperties => ({
  position: "fixed",
  left: 0,
  top: 0,
  width,
  height,
  zIndex: 10,
  pointerEvents: "none",
  willChange: "transform",
});

const ghostFaceStyle: CSSProperties = {
  position: "relative",
  width: "100%",
  height: "100%",
  borderRadius: 8,
  overflow: "hidden",
  background: "#fff",
  border: "1px solid rgba(255,255,255,.18)",
  transform: `scale(${ORGANIZER_DRAG.SCALE})`,
  boxShadow: "0 16px 32px rgba(0,0,0,.5)",
};

const tileImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  pointerEvents: "none",
};

const tilePlaceholderStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#999",
  fontSize: "0.8125rem",
};

const tileBadgeStyle: CSSProperties = {
  position: "absolute",
  bottom: 3,
  left: 4,
  minWidth: 18,
  height: 18,
  padding: "0 4px",
  borderRadius: 9,
  background: "rgba(0,0,0,.62)",
  color: "#fff",
  fontSize: "0.6875rem",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const tileCropStyle: CSSProperties = {
  position: "absolute",
  bottom: 3,
  right: 4,
  width: 18,
  height: 18,
  borderRadius: 9,
  background: "rgba(0,0,0,.62)",
  color: "#fff",
  fontSize: 11, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const tileCheckStyle = (selected: boolean): CSSProperties => ({
  position: "absolute",
  top: 3,
  right: 4,
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: selected ? "#4c9aff" : "rgba(0,0,0,.35)",
  border: selected ? "none" : "1px solid rgba(255,255,255,.7)",
  color: "#fff",
  fontSize: 12, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
});

const actionsStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  padding: "10px 14px",
  borderTop: "1px solid rgba(255,255,255,.1)",
};

const actionBtnStyle: CSSProperties = {
  padding: "9px 14px",
  borderRadius: 10,
  border: "1px solid rgba(255,255,255,.2)",
  background: "transparent",
  color: "#fff",
  fontSize: "0.875rem",
  cursor: "pointer",
};

const ghostBtnStyle: CSSProperties = {
  padding: "6px 10px",
  borderRadius: 8,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const statusStyle: CSSProperties = {
  margin: 0,
  padding: "0 14px 10px",
  fontSize: "0.8125rem",
  color: "rgba(255,255,255,.7)",
  textAlign: "center",
};

const scrimStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  background: "rgba(0,0,0,.45)",
};

const sheetPanelStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: "14px 14px calc(14px + env(safe-area-inset-bottom, 0px))",
  borderRadius: "16px 16px 0 0",
  background: "#2c2c2e",
  boxShadow: "0 -8px 30px rgba(0,0,0,.5)",
};

const sheetHeadStyle: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 12,
};

const sheetTitleStyle: CSSProperties = { fontWeight: 600, fontSize: "1rem" };

const optionHintStyle: CSSProperties = { margin: 0, fontSize: "0.8125rem", color: "rgba(255,255,255,.55)" };

const sheetPrimaryStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: 10,
  border: "none",
  background: "#4c9aff",
  color: "#fff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

// The second answer to a two-answer question: equal weight to the primary in size and hit
// target, quieter in colour, because neither is the "safe" one — they are simply different.
const sheetSecondaryStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: 10,
  border: "1px solid rgba(255,255,255,.25)",
  background: "transparent",
  color: "#fff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

// Throwing the changes away: same shape as the others so it is as easy to hit, red so it is
// never hit by mistake for "Save".
const sheetDestructiveStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: 10,
  border: "1px solid rgba(255,120,110,.4)",
  background: "transparent",
  color: "#ff9a94",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const sheetCancelStyle: CSSProperties = {
  padding: "10px 14px",
  borderRadius: 10,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const errorStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.8125rem",
  color: "#ff9a94",
  textAlign: "center",
};
