import { describe, expect, it } from "vitest";
import {
  DEFAULT_PEDAL,
  assignKey,
  isTypingTarget,
  keyIdOf,
  keyLabel,
  keysLabel,
  parsePedalMap,
  pedalActionFor,
  takesActivation,
  type PedalMap,
} from "./pagePedal.ts";

/** What a real page turner sends, by vendor mode — the table this module exists to satisfy. */
const PEDAL_MODES: [string, string, string][] = [
  ["AirTurn mode 1 / iRig BlueTurn", "ArrowUp", "ArrowDown"],
  ["AirTurn mode 2 / PageFlip", "ArrowLeft", "ArrowRight"],
  ["AirTurn mode 3", "PageUp", "PageDown"],
  ["footswitch space mode", "Backspace", " "],
];

const press = (key: string, mods: Partial<Record<string, boolean>> = {}) =>
  keyIdOf({ key, ...mods });

describe("keyIdOf", () => {
  it("names the keys a pedal sends", () => {
    expect(press("ArrowDown")).toBe("ArrowDown");
    expect(press("PageUp")).toBe("PageUp");
    expect(press(" ")).toBe("Space");
    expect(press("Spacebar")).toBe("Space"); // older WebKit's name for it
  });

  it("folds a printable character to lower case under its own prefix", () => {
    expect(press("b")).toBe("char:b");
    expect(press("B", { shiftKey: true })).toBe("char:b");
    // …so the letter P can never be confused with the PageUp key.
    expect(press("p")).not.toBe(press("PageUp"));
  });

  it("keeps a modified key distinct from the bare one", () => {
    expect(press("ArrowDown", { ctrlKey: true })).toBe("ctrl+ArrowDown");
    expect(press("ArrowDown", { ctrlKey: true })).not.toBe(press("ArrowDown"));
    expect(press("ArrowDown", { shiftKey: true })).toBe("shift+ArrowDown");
  });

  it("is null for a modifier being held on its own", () => {
    for (const k of ["Shift", "Control", "Alt", "Meta", "Unidentified", ""]) {
      expect(keyIdOf({ key: k })).toBeNull();
    }
  });
});

describe("the default mapping", () => {
  it.each(PEDAL_MODES)("turns both ways for %s", (_mode, back, forward) => {
    expect(pedalActionFor(press(back), DEFAULT_PEDAL)).toBe("prev");
    expect(pedalActionFor(press(forward), DEFAULT_PEDAL)).toBe("next");
  });

  it("ignores a key no pedal mode uses", () => {
    expect(pedalActionFor(press("q"), DEFAULT_PEDAL)).toBeNull();
    expect(pedalActionFor(press("Escape"), DEFAULT_PEDAL)).toBeNull();
    expect(pedalActionFor(null, DEFAULT_PEDAL)).toBeNull();
  });

  it("never maps Enter — it presses the focused button", () => {
    expect(pedalActionFor("Enter", DEFAULT_PEDAL)).toBeNull();
  });

  it("does nothing at all when switched off", () => {
    const off: PedalMap = { ...DEFAULT_PEDAL, on: false };
    expect(pedalActionFor("ArrowDown", off)).toBeNull();
  });
});

describe("assignKey", () => {
  it("learns a key the defaults do not cover", () => {
    const map = assignKey(DEFAULT_PEDAL, "next", "char:b");
    expect(pedalActionFor("char:b", map)).toBe("next");
    // and leaves the pedal that already worked working
    expect(pedalActionFor("ArrowDown", map)).toBe("next");
  });

  it("un-reverses a pedal in two presses", () => {
    // A pedal whose modes are back-to-front: it sends ↑ to go forwards, ↓ to go back.
    let map = assignKey(DEFAULT_PEDAL, "next", "ArrowUp");
    map = assignKey(map, "prev", "ArrowDown");
    expect(pedalActionFor("ArrowUp", map)).toBe("next");
    expect(pedalActionFor("ArrowDown", map)).toBe("prev");
  });

  it("does not list the same key twice", () => {
    const map = assignKey(DEFAULT_PEDAL, "next", "ArrowDown");
    expect(map.next.filter((k) => k === "ArrowDown")).toHaveLength(1);
  });
});

describe("parsePedalMap", () => {
  it("falls back to the defaults for nothing, junk and the wrong shape", () => {
    expect(parsePedalMap(null)).toEqual(DEFAULT_PEDAL);
    expect(parsePedalMap("{oh no")).toEqual(DEFAULT_PEDAL);
    expect(parsePedalMap("42")).toEqual(DEFAULT_PEDAL);
    expect(parsePedalMap("null")).toEqual(DEFAULT_PEDAL);
  });

  it("refuses a map that can only go one way", () => {
    expect(parsePedalMap(JSON.stringify({ on: true, next: ["ArrowDown"], prev: [] })).prev).toEqual(
      DEFAULT_PEDAL.prev,
    );
  });

  it("round-trips a learned map, and remembers being switched off", () => {
    const learned = assignKey({ ...DEFAULT_PEDAL, on: false }, "next", "char:b");
    expect(parsePedalMap(JSON.stringify(learned))).toEqual(learned);
  });

  it("drops non-string and duplicate entries", () => {
    const m = parsePedalMap(
      JSON.stringify({ on: true, next: ["ArrowDown", "ArrowDown", 7, null], prev: ["ArrowUp"] }),
    );
    expect(m.next).toEqual(["ArrowDown"]);
  });
});

describe("labels", () => {
  it("prints a key the way a player would say it", () => {
    expect(keyLabel("ArrowDown")).toBe("↓ Down arrow");
    expect(keyLabel("PageDown")).toBe("Page Down");
    expect(keyLabel("char:b")).toBe("B");
    expect(keyLabel("ctrl+ArrowDown")).toBe("Ctrl + ↓ Down arrow");
    expect(keyLabel("F13")).toBe("F13"); // unknown keys print as themselves
  });

  it("says so when a direction has nothing mapped", () => {
    expect(keysLabel([])).toBe("not set");
    expect(keysLabel(["Space", "PageDown"])).toBe("Space, Page Down");
  });
});

// A stand-in for the DOM nodes the two guards inspect — they read a tag name and one attribute.
const el = (tagName: string, tabindex = false): Element =>
  ({ tagName, hasAttribute: (a: string) => tabindex && a === "tabindex" }) as unknown as Element;

describe("when the pedal keeps its hands off", () => {
  it("stands aside while something is being typed into", () => {
    expect(isTypingTarget(el("INPUT"))).toBe(true);
    expect(isTypingTarget(el("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(el("SELECT"))).toBe(true);
    expect(isTypingTarget(el("DIV"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true } as unknown as Element)).toBe(
      true,
    );
  });

  it("lets Space press a focused button instead of turning the page", () => {
    expect(takesActivation("Space", el("BUTTON"))).toBe(true);
    expect(takesActivation("Enter", el("A"))).toBe(true);
    // …but an arrow key has no second meaning on a button, so it always turns.
    expect(takesActivation("ArrowDown", el("BUTTON"))).toBe(false);
    // …and Space over the page itself is a page turn.
    expect(takesActivation("Space", el("DIV"))).toBe(false);
    expect(takesActivation("Space", null)).toBe(false);
  });
});
