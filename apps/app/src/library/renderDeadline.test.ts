import { describe, expect, it, vi } from "vitest";

import { isRenderTimeout, RENDER_DEADLINE_MS, RenderTimeout, withDeadline } from "./renderDeadline.ts";

/** A controllable clock, so a twenty-second deadline can be tested in microseconds. */
const fakeTimers = () => {
  const pending = new Map<number, () => void>();
  let next = 1;
  return {
    timers: {
      set: (fn: () => void, _ms: number) => {
        const id = next++;
        pending.set(id, fn);
        return id;
      },
      clear: (id: number) => {
        pending.delete(id);
      },
    },
    fire: () => {
      for (const fn of [...pending.values()]) fn();
      pending.clear();
    },
    outstanding: () => pending.size,
  };
};

describe("withDeadline", () => {
  it("passes a resolved value straight through", async () => {
    const c = fakeTimers();
    await expect(withDeadline(Promise.resolve(7), 10, "x", undefined, c.timers)).resolves.toBe(7);
  });

  it("passes a rejection straight through, unchanged", async () => {
    const c = fakeTimers();
    const boom = new Error("boom");
    await expect(withDeadline(Promise.reject(boom), 10, "x", undefined, c.timers)).rejects.toBe(
      boom,
    );
  });

  it("clears its timer once the promise settles, so nothing is left armed", async () => {
    const c = fakeTimers();
    await withDeadline(Promise.resolve(1), 10, "x", undefined, c.timers);
    expect(c.outstanding()).toBe(0);
  });

  it("THE BUG: a promise that never settles rejects instead of hanging for ever", async () => {
    const c = fakeTimers();
    // This is the shape of a pdf.js worker torn down under memory pressure: no value, no
    // rejection, just silence. Before the deadline, the reader waited on this for ever — the
    // page stayed claimed, its queue stayed blocked, and the filmstrip starved behind it.
    const never = new Promise<number>(() => {});
    const guarded = withDeadline(never, 10, "render(16)", undefined, c.timers);
    c.fire();
    await expect(guarded).rejects.toThrow(RenderTimeout);
    await expect(guarded).rejects.toThrow("timed out waiting for render(16)");
  });

  it("asks the caller to cancel when it gives up", async () => {
    const c = fakeTimers();
    const cancel = vi.fn();
    const guarded = withDeadline(new Promise(() => {}), 10, "render(3)", cancel, c.timers);
    c.fire();
    await expect(guarded).rejects.toThrow(RenderTimeout);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("still gives up when cancelling throws — stopping waiting is the point", async () => {
    const c = fakeTimers();
    const guarded = withDeadline(
      new Promise(() => {}),
      10,
      "render(3)",
      () => {
        throw new Error("cancel failed");
      },
      c.timers,
    );
    c.fire();
    await expect(guarded).rejects.toThrow(RenderTimeout);
  });

  it("a late settle after the deadline cannot resurrect the call", async () => {
    const c = fakeTimers();
    let settle: (v: number) => void = () => {};
    const slow = new Promise<number>((r) => {
      settle = r;
    });
    const guarded = withDeadline(slow, 10, "x", undefined, c.timers);
    c.fire();
    settle(42); // pdf.js finally answers, long after we stopped waiting
    await expect(guarded).rejects.toThrow(RenderTimeout);
  });

  it("is recognisable as a timeout rather than a cancellation", () => {
    expect(isRenderTimeout(new RenderTimeout("x"))).toBe(true);
    const cancelled = new Error("cancelled");
    cancelled.name = "RenderingCancelledException";
    expect(isRenderTimeout(cancelled)).toBe(false);
    expect(isRenderTimeout("not an error")).toBe(false);
  });

  it("waits far longer than any honest render", () => {
    // A cold JPEG2000 page measures ~0.5-1s on the devices this ships to; the deadline must be a
    // large multiple of that or it would abandon renders that were going to finish.
    expect(RENDER_DEADLINE_MS).toBeGreaterThanOrEqual(10_000);
  });
});
