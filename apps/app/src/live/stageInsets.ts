import { useEffect, useState, type RefObject } from "react";

/**
 * How much room the performance stage's docked banner takes OFF the sheet.
 *
 * THE BUG THIS FIXES. The stage's bars are absolutely positioned over the page: the top one is a
 * thin title bar that sits on the page's own top margin, but the bottom one is the metronome, the
 * note strip (up to 22vh of it) and the transport — a deep band. The reader fits a WHOLE PAGE to
 * the box it is given, so on a landscape iPad the page's last system lands exactly where that band
 * is and the notes you are about to play are behind it. Reserving the band's height inside the
 * sheet's box makes the page fit ABOVE it instead — the reader re-fits on the size change by
 * itself, since it watches its own container.
 *
 * WHY MEASURED AND NOT A CONSTANT: the band's height is the sum of whatever the run is showing
 * (metronome, strip, transport) plus the home-indicator inset, and it changes when a take starts.
 * A constant would be wrong on every device and every phase.
 *
 * WHY IT IS NOT GIVEN BACK WHEN THE CHROME FADES: the bars fade on a 3s idle but keep their box,
 * so the reserve is steady. Handing the space back would re-fit — and visibly re-scale — the page
 * every time the bars came and went, which is a worse trade than a strip of grey under the last
 * system while nothing is docked there.
 */

/**
 * The overlap between a sheet box and a bar docked over it, in CSS px: how far the bar's top edge
 * cuts into the sheet. Zero when the bar sits clear of it (or when either measurement is missing —
 * an un-laid-out overlay must never invent an inset).
 *
 * Pure so the one number that decides whether the last line is readable is testable without a DOM.
 */
export function chromeOverlap(sheetBottom: number, barTop: number): number {
  if (!Number.isFinite(sheetBottom) || !Number.isFinite(barTop)) return 0;
  return Math.max(0, Math.round(sheetBottom - barTop));
}

/**
 * Live `chromeOverlap` for two mounted elements — the sheet's box and the bar docked over it.
 *
 * Re-measures whenever either box changes (a take starting adds the metronome and the strip; a
 * rotation changes both) via one observer, and on mount. The sheet's own bottom edge does not move
 * when the caller applies the returned inset as padding — it is a flex child of a fixed-height
 * overlay — so measuring cannot feed itself.
 */
export function useChromeOverlap(
  sheetRef: RefObject<HTMLElement | null>,
  barRef: RefObject<HTMLElement | null>,
): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const sheet = sheetRef.current;
    const bar = barRef.current;
    if (!sheet || !bar) return;
    const measure = () =>
      setInset(chromeOverlap(sheet.getBoundingClientRect().bottom, bar.getBoundingClientRect().top));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(sheet);
    ro.observe(bar);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [sheetRef, barRef]);
  return inset;
}
