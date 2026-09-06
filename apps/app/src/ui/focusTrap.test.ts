import { describe, expect, it } from "vitest";
import { nextTrapStop } from "./focusTrap.ts";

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
