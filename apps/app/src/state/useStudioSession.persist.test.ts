/**
 * The studio clock's localStorage tier, actually executed.
 *
 * vitest runs in Node, where there is no localStorage, so `canStore()` is false and
 * every guarded store in the app silently skips both halves of its persistence —
 * the parse on the way in and the scoped write on the way out. Fifty studio-clock
 * tests stayed green through both. What that leaves unguarded is not hypothetical:
 * bump the stored shape without a matching branch in parseStored and the day's
 * minutes are dropped at every launch, or write to KEY instead of scopedKey(KEY)
 * and a second account on the same phone inherits the first one's practice — the
 * account bleed accountScope exists to prevent. The durable mirror tier only partly
 * covers the first (it is written every 60s, so a force-quit still loses a minute)
 * and does not cover the second at all.
 *
 * So these install a Storage stand-in and drive the real read/write paths.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/student.ts", () => ({ recordStudioSession: vi.fn().mockResolvedValue(true) }));

import { accountScope } from "./accountScope.ts";
import { emptyTotals, STUDIO_VERSION, todayMs } from "./studioTime.ts";
import { useStudioSession } from "./useStudioSession.ts";

const KEY = "tentacle.studio.v1";

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const store = () => useStudioSession.getState();

/** A relaunch: the process is new, so the store paints from storage alone.
 *  A scope round-trip is what re-runs loadStored() for the given account. */
function relaunchAs(owner: string | null): void {
  useStudioSession.setState({ totals: emptyTotals(), breakTotals: emptyTotals() });
  accountScope.switchTo(owner === null ? "___nobody___" : null);
  accountScope.switchTo(owner);
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memStorage());
  accountScope.switchTo(null);
  useStudioSession.setState({ totals: emptyTotals(), breakTotals: emptyTotals() });
});

describe("studio time — the persisted tier", () => {
  it("writes the day's minutes where the next launch looks for them", () => {
    accountScope.switchTo("ken");
    store().enter();
    store().accrue(20 * 60_000);
    store().flush();

    const raw = localStorage.getItem(`${KEY}::u:ken`);
    expect(raw).not.toBeNull();
    const blob = JSON.parse(raw!) as { version: number; totals: { lifetimeMs: number } };
    expect(blob.version).toBe(STUDIO_VERSION);
    expect(blob.totals.lifetimeMs).toBe(20 * 60_000);
    // The bare key is the SIGNED-OUT scope's. An account writing there is the bleed.
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("reads them back on the next launch", () => {
    accountScope.switchTo("ken");
    store().enter();
    store().accrue(20 * 60_000);
    store().flush();

    relaunchAs("ken");
    expect(todayMs(store().totals)).toBe(20 * 60_000);
    expect(store().totals.lifetimeMs).toBe(20 * 60_000);
  });

  it("keeps two accounts on the same device apart", () => {
    accountScope.switchTo("ken");
    store().enter();
    store().accrue(20 * 60_000);
    store().flush();

    accountScope.switchTo("ava"); // the next student picks the iPad up
    expect(todayMs(store().totals)).toBe(0);
    store().enter();
    store().accrue(5 * 60_000);
    store().flush();

    relaunchAs("ken");
    expect(todayMs(store().totals)).toBe(20 * 60_000); // not 25
    relaunchAs("ava");
    expect(todayMs(store().totals)).toBe(5 * 60_000);
  });

  it("restores a blob written before break time was kept", () => {
    // The stored shape has grown once already; an older blob has no breakTotals,
    // and the practice minutes in it must still come back.
    localStorage.setItem(
      `${KEY}::u:ken`,
      JSON.stringify({ version: STUDIO_VERSION, totals: { daily: {}, lifetimeMs: 900_000 } }),
    );
    relaunchAs("ken");
    expect(store().totals.lifetimeMs).toBe(900_000);
    expect(store().breakTotals.lifetimeMs).toBe(0);
  });

  it("treats an unreadable blob as no practice rather than crashing the clock", () => {
    localStorage.setItem(`${KEY}::u:ken`, "{ this is not json");
    relaunchAs("ken");
    expect(store().totals.lifetimeMs).toBe(0);

    localStorage.setItem(`${KEY}::u:ken`, JSON.stringify({ version: 99, totals: "nonsense" }));
    relaunchAs("ken");
    expect(store().totals.lifetimeMs).toBe(0);
  });
});
