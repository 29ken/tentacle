/**
 * The hidden file picker's three endings, reconciled.
 *
 * The one that matters is the slow one: iOS closes the photo sheet, focus comes
 * back, and the file arrives a second or two later once the HEIC has been
 * transcoded. A grace that expired first, and latched, meant the photo the
 * player chose was thrown away as a cancel — with nothing on screen to say so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileInputSettler, PICKER_SETTLE_MS } from "./pickImage.ts";

const file = { name: "IMG_0001.HEIC" } as unknown as File;

describe("fileInputSettler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps a file that arrives after focus came back, however slowly", () => {
    const finish = vi.fn();
    const s = fileInputSettler(finish);
    s.focusReturned();
    vi.advanceTimersByTime(1500); // longer than the desktop-sized grace this once had
    expect(finish).not.toHaveBeenCalled();
    s.change(file);
    expect(finish).toHaveBeenCalledWith(file);
    // …and the grace, now moot, never follows up with a cancel.
    vi.advanceTimersByTime(PICKER_SETTLE_MS * 2);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("reads focus back with nothing, for long enough, as a cancel", () => {
    // A browser that never fires `cancel` (iOS before 16.4) has no other way to
    // say the player backed out; without this the caller hangs on "Loading".
    const finish = vi.fn();
    const s = fileInputSettler(finish);
    s.focusReturned();
    s.focusReturned(); // focus flickers while a sheet dismisses; still one grace
    vi.advanceTimersByTime(PICKER_SETTLE_MS - 1);
    expect(finish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(finish).toHaveBeenCalledWith(null);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("takes the browser's own cancel at once, and only once", () => {
    const finish = vi.fn();
    const s = fileInputSettler(finish);
    s.focusReturned();
    s.cancel();
    expect(finish).toHaveBeenCalledWith(null);
    s.change(file); // a stray change after the fact changes nothing
    vi.advanceTimersByTime(PICKER_SETTLE_MS * 2);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("waits well past the transcode of a big photo", () => {
    // Guard on the figure itself: a "tidy-up" back toward the old 800 ms would
    // reopen the race on the very phones this exists for.
    expect(PICKER_SETTLE_MS).toBeGreaterThanOrEqual(3000);
  });
});
