import { describe, expect, it } from "vitest";
import { nextTrapStop, trapHolds } from "./focusTrap.ts";

describe("trapHolds", () => {
  // The Hatchery's Rates sheet renders inside the Hatchery door's own element,
  // so the door's trap counts the sheet's last button as its own last stop —
  // and, having mounted first, its document listener runs first. Tab off the
  // sheet's last control would land on the door's ✕, underneath the sheet.
  const contains = (outer: string, inner: string) => inner.startsWith(outer);

  it("hands the ring to a dialog nested inside this one", () => {
    expect(trapHolds("door", ["door", "door/sheet"], contains)).toBe(false);
    expect(trapHolds("door/sheet", ["door", "door/sheet"], contains)).toBe(true);
  });

  it("keeps it when nothing is nested inside", () => {
    expect(trapHolds("door", ["door"], contains)).toBe(true);
    // Two dialogs side by side (neither inside the other) both keep their own.
    expect(trapHolds("door", ["door", "sheet"], contains)).toBe(true);
  });
});

describe("nextTrapStop", () => {
  const items = ["back", "buy", "close"];

  it("leaves the interior of the ring to the browser", () => {
    expect(nextTrapStop(items, "back", false)).toBeNull();
    expect(nextTrapStop(items, "buy", false)).toBeNull();
    expect(nextTrapStop(items, "buy", true)).toBeNull();
  });

  it("wraps off the end back to the start", () => {
    expect(nextTrapStop(items, "close", false)).toBe("back");
  });

  it("wraps off the top back to the end", () => {
    expect(nextTrapStop(items, "back", true)).toBe("close");
  });

  it("pulls focus back in when it has already escaped the dialog", () => {
    // This is the bug: Tab had landed on the screen the dialog covers.
    expect(nextTrapStop(items, null, false)).toBe("back");
    expect(nextTrapStop(items, null, true)).toBe("close");
    // Focused inside the dialog but not itself a stop (the dialog element).
    expect(nextTrapStop(items, "dialog", false)).toBe("back");
  });

  it("holds a single-control dialog on that control", () => {
    expect(nextTrapStop(["close"], "close", false)).toBe("close");
    expect(nextTrapStop(["close"], "close", true)).toBe("close");
  });

  it("has nothing to say about a dialog with no controls", () => {
    expect(nextTrapStop([], null, false)).toBeNull();
  });
});
