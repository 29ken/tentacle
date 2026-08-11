// The store that parks a blocked request while the prompt is up. The failure that
// matters here is a stranded promise: a request that asks, never gets settled, and
// hangs forever — so every path through close() must settle, and every path that
// refuses to ask must resolve false immediately rather than parking.
import { beforeEach, describe, expect, it } from "vitest";

import { useAgeGate } from "./ageGate.ts";

const reset = () =>
  useAgeGate.setState({ open: false, pending: false, dismissed: false, settle: null });

beforeEach(reset);

describe("useAgeGate", () => {
  it("opens on ask and resolves true once granted", async () => {
    const waiting = useAgeGate.getState().ask();
    expect(useAgeGate.getState().open).toBe(true);

    useAgeGate.getState().close("granted");
    await expect(waiting).resolves.toBe(true);
    expect(useAgeGate.getState().open).toBe(false);
  });

  it("resolves FALSE on a dismissal, so the caller keeps its original error", async () => {
    const waiting = useAgeGate.getState().ask();
    useAgeGate.getState().close("dismissed");
    await expect(waiting).resolves.toBe(false);
  });

  it("resolves false for an under-13 answer — retrying would only 403 again", async () => {
    const waiting = useAgeGate.getState().ask();
    useAgeGate.getState().close("pending");
    await expect(waiting).resolves.toBe(false);
    expect(useAgeGate.getState().pending).toBe(true);
  });

  it("stops asking once dismissed this session", async () => {
    useAgeGate.getState().close("dismissed"); // sets dismissed with nothing parked
    await expect(useAgeGate.getState().ask()).resolves.toBe(false);
    expect(useAgeGate.getState().open).toBe(false); // never re-opened
  });

  it("stops asking once the account is known to be under-13", async () => {
    useAgeGate.setState({ pending: true });
    await expect(useAgeGate.getState().ask()).resolves.toBe(false);
    expect(useAgeGate.getState().open).toBe(false);
  });

  it("never strands a second asker while a prompt is already up", async () => {
    const first = useAgeGate.getState().ask();
    const second = useAgeGate.getState().ask();
    // The second resolves immediately rather than replacing `settle` and
    // orphaning the first — that swap is how a request hangs forever.
    await expect(second).resolves.toBe(false);

    useAgeGate.getState().close("granted");
    await expect(first).resolves.toBe(true);
  });

  it("closing with nothing parked is a no-op, not a crash", () => {
    expect(() => useAgeGate.getState().close("granted")).not.toThrow();
  });
});
