import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookIcon, HomeIcon, MicIcon, PeopleIcon, PersonIcon } from "./icons.tsx";
import { impactMedium, selectionChanged, selectionEnd, selectionStart } from "./haptics.ts";

/** The five primary destinations, in bar order. */
export type RootTab = "home" | "community" | "karaoke" | "library" | "account";

interface NavItem {
  id: RootTab;
  label: string;
  /** Filled when active, outline otherwise (Instagram-style). */
  icon: (filled: boolean) => ReactNode;
}

const ITEMS: NavItem[] = [
  { id: "home", label: "Home", icon: (f) => <HomeIcon filled={f} /> },
  { id: "community", label: "Community", icon: () => <PeopleIcon /> },
  { id: "karaoke", label: "Karaoke", icon: (f) => <MicIcon filled={f} /> },
  { id: "library", label: "Library", icon: () => <BookIcon /> },
  { id: "account", label: "Account", icon: (f) => <PersonIcon filled={f} /> },
];

/** Left-to-right bar order — the one source of truth for swipe-to-page (see
 *  useSwipeTabs) so paging always matches the visible nav. */
export const ROOT_TAB_ORDER: RootTab[] = ITEMS.map((it) => it.id);

/** Press-and-hold this long (ms) to enter slide-to-pick mode. */
const HOLD_MS = 260;
/** Cancel the hold if the finger wanders more than this before it fires. */
const HOLD_SLOP = 14;

/**
 * Persistent bottom tab bar — the app's primary navigation. Two ways to switch:
 *  • a plain tap, or
 *  • press-and-hold any item (a firm haptic confirms), then slide along the bar
 *    — each item ticks as the highlight passes over it — and release on the one
 *    you want.
 *
 * Pinned to the bottom safe area; each item is a 44px+ touch target and the
 * active tab is tinted with the mint primary container.
 */
export function BottomNav({
  active,
  onSelect,
}: {
  active: RootTab;
  onSelect: (tab: RootTab) => void;
}) {
  const navRef = useRef<HTMLElement | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // The item the finger is hovering during a slide (null = not scrubbing).
  const [hover, setHover] = useState<RootTab | null>(null);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    let holdTimer: number | undefined;
    let scrubbing = false;
    let startX = 0;
    let startY = 0;
    let current: RootTab | null = null;
    // Suppress the click that a touch sequence synthesizes after a scrub.
    let suppressNextClick = false;

    const tabAt = (x: number, y: number): RootTab | null => {
      const el = document.elementFromPoint(x, y);
      const item = el instanceof Element ? el.closest("[data-tab]") : null;
      return (item?.getAttribute("data-tab") as RootTab | null) ?? null;
    };

    const clearHold = () => {
      if (holdTimer !== undefined) {
        window.clearTimeout(holdTimer);
        holdTimer = undefined;
      }
    };

    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      const touched = tabAt(startX, startY);
      holdTimer = window.setTimeout(() => {
        scrubbing = true;
        current = touched;
        impactMedium();
        selectionStart();
        setHover(touched);
      }, HOLD_MS);
    };

    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!scrubbing) {
        // Wandered before the hold fired → it's a scroll/tap, not a scrub.
        if (Math.abs(t.clientX - startX) > HOLD_SLOP || Math.abs(t.clientY - startY) > HOLD_SLOP) {
          clearHold();
        }
        return;
      }
      e.preventDefault(); // own the gesture so nothing scrolls under us
      const over = tabAt(t.clientX, t.clientY);
      if (over && over !== current) {
        current = over;
        selectionChanged();
        setHover(over);
      }
    };

    const end = () => {
      clearHold();
      if (scrubbing) {
        scrubbing = false;
        suppressNextClick = true;
        selectionEnd();
        if (current) onSelectRef.current(current);
        current = null;
        setHover(null);
      }
    };

    // A scrub releases a synthesized click on the start element — swallow it
    // (capture phase, before the item's onClick) so it can't re-select.
    const onClickCapture = (e: MouseEvent) => {
      if (suppressNextClick) {
        suppressNextClick = false;
        e.stopPropagation();
        e.preventDefault();
      }
    };

    nav.addEventListener("touchstart", start, { passive: true });
    nav.addEventListener("touchmove", move, { passive: false });
    nav.addEventListener("touchend", end, { passive: true });
    nav.addEventListener("touchcancel", end, { passive: true });
    nav.addEventListener("click", onClickCapture, true);
    return () => {
      clearHold();
      nav.removeEventListener("touchstart", start);
      nav.removeEventListener("touchmove", move);
      nav.removeEventListener("touchend", end);
      nav.removeEventListener("touchcancel", end);
      nav.removeEventListener("click", onClickCapture, true);
    };
  }, []);

  return (
    <nav
      ref={navRef}
      className={["bottom-nav", hover ? "scrubbing" : ""].join(" ")}
      role="tablist"
      aria-label="Primary"
    >
      {ITEMS.map((it) => {
        const on = active === it.id;
        const primary = it.id === "karaoke";
        const hovered = hover === it.id;
        return (
          <button
            key={it.id}
            data-tab={it.id}
            role="tab"
            aria-selected={on}
            aria-label={it.label}
            data-tour={`nav-${it.id}`}
            className={[
              "bottom-nav-item",
              primary ? "bottom-nav-primary" : "",
              on ? "active" : "",
              hovered ? "scrub-hover" : "",
            ].join(" ")}
            onClick={() => onSelect(it.id)}
          >
            <span className="bottom-nav-icon" aria-hidden="true">
              {it.icon(on)}
            </span>
            <span className="bottom-nav-label">{it.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
