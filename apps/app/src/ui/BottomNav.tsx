import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BookIcon, HomeIcon, MicIcon, PeopleIcon, PersonIcon } from "./icons.tsx";
import { impactMedium, selectionChanged, selectionEnd, selectionStart, tapLight } from "./haptics.ts";
import { useGamification } from "../state/useGamification.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { levelFromXp } from "../state/quests.ts";
import { useNotifications } from "../notifications/useNotifications.ts";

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
  { id: "community", label: "Community", icon: (f) => <PeopleIcon filled={f} /> },
  { id: "karaoke", label: "Studio", icon: (f) => <MicIcon filled={f} /> },
  { id: "library", label: "Library", icon: (f) => <BookIcon filled={f} /> },
  { id: "account", label: "Account", icon: (f) => <PersonIcon filled={f} /> },
];

/** Press-and-hold this long (ms) to enter slide-to-pick mode. */
const HOLD_MS = 260;
/** Cancel the hold if the finger wanders more than this before it fires. */
const HOLD_SLOP = 14;
/**
 * How long after a scrub the click it synthesizes is still plausible.
 *
 * The browser fires that click within a frame or two of the touchend, so this is
 * generous — but it has to expire, because the release the flag is armed from is
 * also `touchcancel` (a scrub taken over by a system gesture, a call banner, a
 * scroll) and that path produces no click at all. Armed for ever, the flag
 * outlives its own gesture and swallows the next genuine tap.
 */
const CLICK_GRACE_MS = 700;

/** The tab that owns the medal cabinet — QuestsView renders inside AccountView. */
const BADGE_TAB: RootTab = "account";
/** How long a freshly-earned badge keeps a dot on that tab. */
const NEW_BADGE_MS = 48 * 60 * 60 * 1000;

/**
 * True when any badge was earned in the last NEW_BADGE_MS. Derived from the
 * unlock dates the store already keeps, so this needs no "seen" bookkeeping of
 * its own — the dot simply ages out.
 */
function hasFreshBadge(unlocked: Record<string, string>, now: number): boolean {
  return Object.values(unlocked).some((at) => {
    const t = Date.parse(at);
    return !Number.isNaN(t) && t <= now && t >= now - NEW_BADGE_MS;
  });
}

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

  // Level progress + a fresh-badge dot ride on the Account tab, so the bar
  // itself shows the motivation loop advancing instead of hiding it two taps in.
  // Level and badges belong to the account, so signed out the Account tab stays
  // a plain icon — matching HomeWidgets, which swaps its streak/XP tiles for a
  // sign-in invite rather than showing anonymous progress.
  const signedIn = useCommunityAuth((s) => s.token != null && s.user != null);
  const xp = useGamification((s) => s.xp);
  const unlocked = useGamification((s) => s.unlocked);
  const { level, into, toNext } = levelFromXp(xp);
  // Same NaN guard as LevelRing: a non-finite ratio would reach CSS as an
  // invalid conic-gradient stop.
  const ratio = into / toNext;
  const frac = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const fresh = signedIn && hasFreshBadge(unlocked, Date.now());
  // Everything the inbox can hold — a follow, a like, an assignment, a turned-in
  // take, a join request — lands in Community, so unread news is a reason to open
  // that tab and its item says so with a dot. The number itself stays on Home's
  // bell; this is the nudge, not the count. Polled by useUnreadPoll at the app
  // root, so reading it here costs no request.
  const unread = useNotifications((s) => s.unread);
  const communityNews = signedIn && unread > 0;

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    let holdTimer: number | undefined;
    let scrubbing = false;
    let startX = 0;
    let startY = 0;
    let current: RootTab | null = null;
    // Until when the click a touch sequence synthesizes after a scrub is to be
    // swallowed (0 = nothing to swallow). A deadline rather than a flag: see
    // CLICK_GRACE_MS.
    let suppressClickUntil = 0;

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
      // A new single-finger touch means the click this was armed for is never
      // coming — clear it, or a cancelled scrub's arming survives to swallow this
      // tap. AFTER the guard, not before: a second finger landing mid-gesture is
      // not a new tap, and disarming on it would let the scrub's own click
      // through to re-select a tab.
      suppressClickUntil = 0;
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
        suppressClickUntil = Date.now() + CLICK_GRACE_MS;
        selectionEnd();
        if (current) onSelectRef.current(current);
        current = null;
        setHover(null);
      }
    };

    // A scrub releases a synthesized click on the start element — swallow it
    // (capture phase, before the item's onClick) so it can't re-select.
    const onClickCapture = (e: MouseEvent) => {
      if (Date.now() < suppressClickUntil) {
        suppressClickUntil = 0;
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
        const ringed = it.id === BADGE_TAB && signedIn;
        const news = it.id === "community" && communityNews;
        const dot = (ringed && fresh) || news;
        return (
          <button
            key={it.id}
            data-tab={it.id}
            role="tab"
            aria-selected={on}
            aria-label={
              ringed
                ? `${it.label} — level ${level}${dot ? ", new badge earned" : ""}`
                : news
                  ? `${it.label} — ${unread} unread`
                  : it.label
            }
            data-tour={`nav-${it.id}`}
            className={[
              "bottom-nav-item",
              primary ? "bottom-nav-primary" : "",
              on ? "active" : "",
              hovered ? "scrub-hover" : "",
            ].join(" ")}
            onClick={() => {
              // Only when the tab actually changes: re-tapping the tab you're
              // already on moves nothing, and a tick with no motion behind it
              // reads as a phantom press. (A scrub's synthesized click never
              // reaches here — onClickCapture swallows it — so this can't
              // double up with selectionEnd.)
              if (!on) tapLight();
              onSelect(it.id);
            }}
          >
            <span
              className={["bottom-nav-icon", ringed ? "bottom-nav-level" : ""].join(" ")}
              style={ringed ? ({ "--p": frac * 100 } as CSSProperties) : undefined}
              aria-hidden="true"
            >
              {it.icon(on)}
            </span>
            {dot && <span className="bottom-nav-dot" aria-hidden="true" />}
            <span className="bottom-nav-label">{it.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
