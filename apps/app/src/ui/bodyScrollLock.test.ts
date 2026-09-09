/**
 * Two sheets, one document — and the scroll has to come back.
 *
 * The Hatchery and the customize sheet are independent booleans on the same
 * screen, and both lock the document while they are up. Each saving and
 * restoring `body.style.overflow` on its own is the pattern that strands it:
 * whichever opened second saves the "hidden" the first wrote, and if the first
 * closes last it puts that back — a document that never scrolls again, with
 * nothing on screen to say why.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const style = { overflow: "" };
vi.stubGlobal("document", { body: { style } });

const { lockBodyScroll } = await import("./bodyScrollLock.ts");

beforeEach(() => {
  style.overflow = "";
});

describe("the document scroll lock", () => {
  it("gives the page back when the last sheet closes", () => {
    const release = lockBodyScroll();
    expect(style.overflow).toBe("hidden");
    release();
    expect(style.overflow).toBe("");
  });

  it("survives two sheets closing in the order they opened", () => {
    // The nasty one: the sheet that opened FIRST is the one that unmounts last.
    const first = lockBodyScroll();
    const second = lockBodyScroll();
    first();
    expect(style.overflow, "released while a sheet is still up").toBe("hidden");
    second();
    expect(style.overflow, "the page is stuck with no sheet on screen").toBe("");
  });

  it("survives them closing in the other order too", () => {
    const first = lockBodyScroll();
    const second = lockBodyScroll();
    second();
    expect(style.overflow).toBe("hidden");
    first();
    expect(style.overflow).toBe("");
  });

  it("counts a release once, however many times it is called", () => {
    // React runs an effect's cleanup twice in development StrictMode.
    const release = lockBodyScroll();
    const other = lockBodyScroll();
    release();
    release();
    expect(style.overflow).toBe("hidden");
    other();
    expect(style.overflow).toBe("");
  });
});
