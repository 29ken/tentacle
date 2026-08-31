import { canStore } from "../../state/canStore.ts";

/**
 * Bluetooth page-turner pedals — what they actually send, and what the reader does about it.
 *
 * WHAT A PEDAL IS, TECHNICALLY. Every page turner a musician can buy (AirTurn BT-200/PED/DUO,
 * PageFlip Firefly/Butterfly, iRig BlueTurn, Coda, Donner, the countless unbranded ones) pairs as
 * a **Bluetooth HID keyboard**. There is no app to write, no BLE service to discover, no pairing
 * UI we can put on a screen: iOS pairs it in Settings ▸ Bluetooth and from then on it is a
 * keyboard with two or four keys, and a footswitch press arrives as an ordinary `keydown` in the
 * web view. So "support pedals" means exactly one thing — *listen for the keys they send, and
 * turn the page*. That is what this module is.
 *
 * WHY A MAP RATHER THAN A FIXED PAIR OF KEYS. The keys are not standardised. Every pedal has
 * several switchable modes and each vendor picked a different default: AirTurn's mode 1 is
 * ↑/↓, its other modes are ←/→, Page Up/Page Down and Space/Enter; PageFlip ships ←/→; the
 * cheap ones sometimes send letters. Worse, which pedal is "forward" is a mode setting too, so
 * the same device can arrive reversed. Hard-coding one pair would work for some players and
 * silently fail for the rest, with nothing on screen to explain it. Instead:
 *
 *  - the DEFAULTS are the union of every common mode, both axes and both paginations, so the
 *    overwhelming majority of pedals turn pages the moment they are paired, with no setup at all;
 *  - and anything else is one press away from working, because the ⚙ ▸ Page-turner panel LEARNS
 *    the key: you step on the pedal and we record what it sent (see `assignKey`). That covers the
 *    reversed pedal and the letter-sending no-name at the same time, without asking a violinist
 *    to know what a scancode is.
 *
 * WHAT WE CANNOT DO. A few pedals have a mode that sends **volume up/down** (they pretend to be
 * headphone buttons rather than a keyboard). Those are consumer-control HID codes, not key
 * presses: iOS routes them to the audio system and no web view ever sees them. There is no
 * workaround from JS — the panel says so, and says which mode to switch to instead.
 *
 * The matching is pure and lives here so it can be tested without a DOM: a page turner that turns
 * the WRONG WAY is exactly the class of bug that costs a pair-and-deploy cycle to notice.
 */

export type PedalAction = "next" | "prev";

/** Which keys mean what. Device-local — it describes the hardware on this stand, not the piece. */
export interface PedalMap {
  /** Master switch. On by default: a pedal that needs enabling is a pedal that looks broken. */
  on: boolean;
  next: string[];
  prev: string[];
}

/** The bits of a `KeyboardEvent` the matcher reads — so tests need no DOM. */
export interface PedalKey {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Keys that are only ever a modifier being held. A pedal in a "Ctrl+…" mode fires one of these
 * first and the real key after; acting on the lone modifier would turn a page per press AND per
 * chord. `Unidentified`/`Dead` are what an unmappable HID code degrades to — useless as an id.
 */
const NOT_A_KEY = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Dead",
  "Unidentified",
  "",
]);

/** Modifier prefixes, in the fixed order `keyIdOf` writes them — so an id is stable to compare. */
const MODS = ["ctrl+", "alt+", "meta+", "shift+"] as const;

/**
 * A stable, storable identity for one key press.
 *
 * `e.key` rather than `e.code`, because what a pedal sends is a *character/keysym* and the layout
 * it lands on is the player's, not ours — a pedal sending "b" must be recognised on a French
 * keyboard layout too. Printable characters are folded to lower case under a `char:` prefix so the
 * id can never collide with a named key (a pedal sending the letter "P" vs. the key `PageUp`).
 * Modifiers are folded in, since some pedal modes send `Ctrl+←`, and the bare `←` of another mode
 * must stay a different key. Shift is ignored for printable characters: it has already changed the
 * character itself, and recording `shift+char:!` would mean the pedal only worked with caps lock
 * in the same state it was learned in.
 *
 * Returns `null` for anything that cannot be a pedal press.
 */
export function keyIdOf(e: PedalKey): string | null {
  const k = e.key;
  if (!k || NOT_A_KEY.has(k)) return null;
  const base =
    k === " " || k === "Spacebar" ? "Space" : k.length === 1 ? `char:${k.toLowerCase()}` : k;
  const printable = base.startsWith("char:");
  let id = base;
  if (e.shiftKey && !printable) id = `shift+${id}`;
  if (e.metaKey) id = `meta+${id}`;
  if (e.altKey) id = `alt+${id}`;
  if (e.ctrlKey) id = `ctrl+${id}`;
  return id;
}

/** Human names for the keys a pedal is likely to send. Anything else prints as itself. */
const KEY_NAMES: Record<string, string> = {
  ArrowUp: "↑ Up arrow",
  ArrowDown: "↓ Down arrow",
  ArrowLeft: "← Left arrow",
  ArrowRight: "→ Right arrow",
  PageUp: "Page Up",
  PageDown: "Page Down",
  Space: "Space",
  Enter: "Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Home: "Home",
  End: "End",
  Escape: "Esc",
};

/** What to print for a learned key, e.g. `ctrl+ArrowDown` → "Ctrl + ↓ Down arrow". */
export function keyLabel(id: string): string {
  let rest = id;
  const parts: string[] = [];
  for (;;) {
    const mod = MODS.find((m) => rest.startsWith(m));
    if (!mod) break;
    rest = rest.slice(mod.length);
    parts.push(mod.slice(0, -1).replace(/^./, (c) => c.toUpperCase()));
  }
  const base = rest.startsWith("char:") ? rest.slice(5).toUpperCase() : (KEY_NAMES[rest] ?? rest);
  parts.push(base);
  return parts.join(" + ");
}

/** A short summary of one side of the map, for the settings row. Empty reads as "not set". */
export function keysLabel(ids: string[]): string {
  return ids.length ? ids.map(keyLabel).join(", ") : "not set";
}

/**
 * The out-of-the-box mapping: the union of every common pedal mode.
 *
 * All four arrow keys AND Page Up/Down are listed on purpose. A pedal set to ←/→ and one set to
 * ↑/↓ both work, and so does a plain Bluetooth keyboard — which is a real second use for this,
 * since a player with a keyboard propped on the stand now has arrow-key paging for free.
 *
 * `Space` is a NEXT because that is the fourth AirTurn mode and a common footswitch default;
 * `Backspace` is its counterpart. `Enter` is deliberately NOT here: it is the one key that also
 * means "press the button I have focused", and a pedal sending it is rare enough that learning it
 * is the better trade (see `takesActivation`).
 */
export const DEFAULT_PEDAL: PedalMap = {
  on: true,
  next: ["ArrowDown", "ArrowRight", "PageDown", "Space"],
  prev: ["ArrowUp", "ArrowLeft", "PageUp", "Backspace"],
};

/** Which way this key press turns the page, or `null` if it is not a pedal key at all. */
export function pedalActionFor(id: string | null, map: PedalMap): PedalAction | null {
  if (!map.on || !id) return null;
  if (map.next.includes(id)) return "next";
  if (map.prev.includes(id)) return "prev";
  return null;
}

/**
 * Learn a key for one direction.
 *
 * Adds rather than replaces — the defaults keep working, so learning does not break a mode you
 * had been using — but STEALS the key from the other direction, which is what makes a reversed
 * pedal fixable in two presses: teach it "next" with the key that was previously "previous" and
 * the old meaning goes away rather than fighting the new one.
 */
export function assignKey(map: PedalMap, action: PedalAction, id: string): PedalMap {
  const other: PedalAction = action === "next" ? "prev" : "next";
  return {
    ...map,
    [action]: map[action].includes(id) ? map[action] : [...map[action], id],
    [other]: map[other].filter((k) => k !== id),
  };
}

// --- storage ------------------------------------------------------------------

const KEY = "tentacle.reader.pedal";

const cleanIds = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((k): k is string => typeof k === "string" && !!k))] : [];

/** Parse a stored map, falling back to the defaults for anything missing or malformed. */
export function parsePedalMap(raw: string | null): PedalMap {
  if (!raw) return DEFAULT_PEDAL;
  try {
    const v = JSON.parse(raw) as Partial<PedalMap> | null;
    if (!v || typeof v !== "object") return DEFAULT_PEDAL;
    const next = cleanIds(v.next);
    const prev = cleanIds(v.prev);
    return {
      on: v.on !== false,
      // A map with nothing on one side would be a reader that can only go forwards — that is a
      // corrupt record, not a choice, so fall back rather than strand the player.
      next: next.length ? next : DEFAULT_PEDAL.next,
      prev: prev.length ? prev : DEFAULT_PEDAL.prev,
    };
  } catch {
    return DEFAULT_PEDAL;
  }
}

export function loadPedalMap(): PedalMap {
  if (!canStore()) return DEFAULT_PEDAL;
  try {
    return parsePedalMap(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_PEDAL;
  }
}

export function savePedalMap(map: PedalMap): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable */
  }
}

// --- when NOT to act ----------------------------------------------------------

/**
 * Is the player typing? A text mark, the rename field, a search box — all of them are places
 * where ↓ and Space mean what they say and must not turn the page out from under the caret.
 */
export function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Would swallowing this key break ordinary keyboard operation of a focused control?
 *
 * Space and Enter ACTIVATE the focused button or link. A player using a real keyboard (or iOS
 * Full Keyboard Access) who has tabbed to ★ and presses Space means "bookmark this", not "turn
 * the page" — so when the focus is on something activatable, those two keys are left alone. The
 * arrows and Page Up/Down have no such second meaning on a button, so they always turn.
 */
export function takesActivation(id: string, el: Element | null): boolean {
  if (id !== "Space" && id !== "Enter") return false;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || el.hasAttribute("tabindex");
}
