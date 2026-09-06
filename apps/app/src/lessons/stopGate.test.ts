import { describe, expect, it } from "vitest";
import { createStopGate } from "./stopGate.ts";

describe("createStopGate", () => {
  it("runs settle once and hands every caller the same take", async () => {
    const gate = createStopGate();
    const take = new Blob(["lesson"]);
    let runs = 0;
    const settle = () => {
      runs += 1;
      return Promise.resolve<Blob | null>(take);
    };

    const all = await Promise.all([gate.stop(settle), gate.stop(settle), gate.stop(settle)]);

    expect(runs).toBe(1);
    expect(all).toEqual([take, take, take]);
  });

  it("keeps a second stop from draining the buffer the first is waiting on", async () => {
    // The double tap. With no timeslice the whole recording lands in one final chunk
    // AFTER stop() was called, so a second settle would empty the buffer first and
    // leave the real stop resolving with nothing.
    const gate = createStopGate();
    let buffer: Blob[] = [];
    const drain = (): Blob | null => {
      const chunks = buffer;
      buffer = [];
      return chunks.length > 0 ? new Blob(chunks) : null;
    };
    const settle = () =>
      new Promise<Blob | null>((resolve) => {
        setTimeout(() => {
          buffer.push(new Blob(["the whole lesson"])); // the final dataavailable
          resolve(drain());
        }, 0);
      });

    const first = gate.stop(settle);
    const second = gate.stop(settle); // tapped again inside the flush window
    const take = await first;

    expect(take).not.toBeNull();
    expect(await second).toBe(take);
  });

  it("still hands back a finished take, so a late stop never reports nothing", async () => {
    const gate = createStopGate();
    const take = new Blob(["lesson"]);
    const first = await gate.stop(() => Promise.resolve<Blob | null>(take));

    // Tapped again after the take was already handed over: settle must not run again
    // over the now-empty buffer.
    expect(await gate.stop(() => Promise.resolve(null))).toBe(first);
  });

  it("reopens for the next take after reset", async () => {
    const gate = createStopGate();
    const one = new Blob(["one"]);
    const two = new Blob(["two"]);

    expect(await gate.stop(() => Promise.resolve<Blob | null>(one))).toBe(one);
    gate.reset();
    expect(await gate.stop(() => Promise.resolve<Blob | null>(two))).toBe(two);
  });
});
