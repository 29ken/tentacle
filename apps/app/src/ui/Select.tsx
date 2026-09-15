/**
 * Themed dropdown that replaces native <select>: iOS draws the native menu as
 * translucent "liquid glass", which CSS can't reach and which fights the tonal
 * theme. The trigger reuses the shared form-control look (styles.css §7) and
 * the menu is an M3 menu drawn with the app's own tokens, portaled to <body>
 * so panel overflow can't clip it.
 *
 * Listbox semantics: trigger button (aria-haspopup/expanded), options with
 * aria-selected, arrow-key navigation, Escape/outside-tap to dismiss.
 *
 * Naming: the trigger's name is built from BOTH the caller's label and the
 * current value (aria-labelledby over a hidden label span and the value span),
 * because a name from either alone loses the other. A native <select> is read as
 * "Instrument, Violin, pop-up button"; a button carrying only its value says what
 * is chosen but not what for ("Violin, pop-up button"), and a button carrying
 * aria-label says what for but never what is chosen — aria-label REPLACES the
 * button's content in the accessible name, so the selection went silent on every
 * screen that named its selects. The two spans stay separate text nodes rather
 * than one composed string so the live translator can still match each by its
 * exact English. The listbox itself takes the plain label. A title that only
 * repeats the label is dropped from the trigger: with the label already in the
 * name, the title would be read a second time as the button's description
 * ("Your instrument, Viola, pop-up button … Your instrument"), and a tooltip
 * that says what the row beside it already says is not worth that.
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { tapLight } from "./haptics.ts";

export interface SelectOption {
  value: string;
  label: string;
  /** Optional heading — consecutive options sharing a group render under it. */
  group?: string;
}

export interface SelectProps {
  /** The selected option's value (numbers compare by their string form). */
  value: string | number;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  title?: string;
  /** Extra class(es) on the wrapper — layout hooks like "drill-select". */
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
}

interface MenuPos {
  left: number;
  top: number;
  minWidth: number;
  maxHeight: number;
  /** Menu opens upward (not enough room below the trigger). */
  up: boolean;
}

const INSET = 8; // keep the menu this far inside the viewport
const GAP = 4; // trigger → menu gap
const MAX_HEIGHT = 320;

export function Select({
  value,
  options,
  onChange,
  disabled,
  title,
  className,
  style,
  "aria-label": ariaLabel,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const labelId = `${menuId}-label`;
  const valueId = `${menuId}-value`;

  const current = String(value);
  const selectedIndex = options.findIndex((o) => o.value === current);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }, [disabled, selectedIndex]);

  const choose = useCallback(
    (opt: SelectOption) => {
      close(true);
      // Only when the value moves — re-picking what's already selected just
      // dismisses the menu, and a tick there would report a change that isn't.
      if (opt.value !== current) {
        tapLight();
        onChange(opt.value);
      }
    },
    [close, current, onChange],
  );

  // Place the menu under (or above) the trigger once it's in the DOM.
  useLayoutEffect(() => {
    if (!open || pos) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const r = trigger.getBoundingClientRect();
    menu.style.minWidth = `${r.width}px`; // measure at final width
    const naturalH = menu.offsetHeight;
    const spaceBelow = window.innerHeight - r.bottom - GAP - INSET;
    const spaceAbove = r.top - GAP - INSET;
    const up = naturalH > spaceBelow && spaceAbove > spaceBelow;
    const maxHeight = Math.min(MAX_HEIGHT, Math.max(120, up ? spaceAbove : spaceBelow));
    const height = Math.min(naturalH, maxHeight);
    const left = Math.max(INSET, Math.min(r.left, window.innerWidth - INSET - menu.offsetWidth));
    const top = up ? r.top - GAP - height : r.bottom + GAP;
    setPos({ left, top, minWidth: r.width, maxHeight, up });
  }, [open, pos]);

  // Once placed: focus the listbox and bring the selected option into view.
  useLayoutEffect(() => {
    if (!pos) return;
    const menu = menuRef.current;
    if (!menu) return;
    menu.focus({ preventScroll: true });
    (menu.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView({
      block: "nearest",
    });
  }, [pos !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the keyboard-active option visible while navigating.
  useEffect(() => {
    if (!open) return;
    const el = menuRef.current?.querySelectorAll('[role="option"]')[active] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  // Dismiss on outside tap, scroll elsewhere, or resize. The anchor includes a
  // wrapping <label> (e.g. the "A4" labels) so a label tap toggles, not closes
  // here and reopens on the forwarded click.
  useEffect(() => {
    if (!open) return;
    const anchor = triggerRef.current?.closest("label") ?? triggerRef.current;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || anchor?.contains(t)) return;
      close(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      close(false);
    };
    const onResize = () => close(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  // If the control becomes disabled mid-flight (e.g. a run starts), fold up.
  useEffect(() => {
    if (disabled && open) close(false);
  }, [disabled, open, close]);

  const onTriggerKeyDown = (e: ReactKeyboardEvent) => {
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      openMenu();
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const o = options[active];
      if (o) choose(o);
    }
  };

  return (
    <div className={className ? `select ${className}` : "select"} style={style}>
      <button
        ref={triggerRef}
        type="button"
        className="select-trigger"
        disabled={disabled}
        title={title === ariaLabel ? undefined : title}
        aria-labelledby={ariaLabel ? `${labelId} ${valueId}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        {/* Hidden, not visually-hidden: an element referenced by aria-labelledby
            contributes its text even when display:none, and nothing has to be
            kept out of the flex row's layout. */}
        {ariaLabel && (
          <span id={labelId} hidden>
            {ariaLabel}
          </span>
        )}
        <span id={valueId} className="select-value">
          {selected?.label ?? current}
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className={pos?.up ? "select-menu up" : "select-menu"}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel}
            aria-activedescendant={`${menuId}-${active}`}
            style={
              pos
                ? {
                    left: pos.left,
                    top: pos.top,
                    minWidth: pos.minWidth,
                    maxHeight: pos.maxHeight,
                  }
                : { visibility: "hidden", left: 0, top: 0 }
            }
            onKeyDown={onMenuKeyDown}
          >
            {options.map((o, i) => (
              <Fragment key={o.value}>
                {o.group && o.group !== options[i - 1]?.group && (
                  <div className="select-group-label">{o.group}</div>
                )}
                <div
                  id={`${menuId}-${i}`}
                  role="option"
                  aria-selected={o.value === current}
                  className={i === active ? "select-option active" : "select-option"}
                  onPointerMove={() => setActive(i)}
                  onClick={() => choose(o)}
                >
                  {o.label}
                </div>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
