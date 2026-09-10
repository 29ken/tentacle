/**
 * The shield rule as a table. Everything awkward about watching an app leave
 * the foreground is a duplicate or an out-of-order event, and those are exactly
 * what a running phone is worst at showing you, so they're settled here.
 */
import { describe, expect, it } from "vitest";
import { awayLabel, emptyShield, shieldStep, AWAY_NOTE_MS } from "./studioShield.ts";

const T0 = 1_700_000_000_000;

describe("shieldStep", () => {
  it("arms the nudge when the app is left", () => {
    const { state, effect } = shieldStep(emptyShield(), { kind: "left", at: T0 });
    expect(effect).toBe("schedule-nudge");
    expect(state.leftAt).toBe(T0);
  });

  it("ignores a second 'left' so the nudge isn't pushed further out", () => {
    // iOS reports one trip to the home screen twice (visibilitychange AND
    // appStateChange). Re-arming on the second would move the notification a
    // further minute away every time the OS repeated itself.
    const first = shieldStep(emptyShield(), { kind: "left", at: T0 });
    const second = shieldStep(first.state, { kind: "left", at: T0 + 400 });
    expect(second.effect).toBe("none");
    expect(second.state.leftAt).toBe(T0);
  });

  it("reports the trip and cancels the nudge on return", () => {
    const left = shieldStep(emptyShield(), { kind: "left", at: T0 });
    const back = shieldStep(left.state, { kind: "returned", at: T0 + 5 * 60_000 });
    expect(back.effect).toBe("cancel-nudge");
    expect(back.state.awayMs).toBe(5 * 60_000);
    expect(back.state.leftAt).toBeNull();
  });

  it("says nothing about a glance shorter than the reporting line", () => {
    const left = shieldStep(emptyShield(), { kind: "left", at: T0 });
    const back = shieldStep(left.state, { kind: "returned", at: T0 + AWAY_NOTE_MS - 1 });
    expect(back.effect).toBe("cancel-nudge"); // still disarm — it never fired
    expect(back.state.awayMs).toBe(0);
  });

  it("keeps the excursion a duplicate 'returned' would have blanked", () => {
    const left = shieldStep(emptyShield(), { kind: "left", at: T0 });
    const back = shieldStep(left.state, { kind: "returned", at: T0 + 4 * 60_000 });
    const again = shieldStep(back.state, { kind: "returned", at: T0 + 4 * 60_000 + 300 });
    expect(again.effect).toBe("none");
    expect(again.state.awayMs).toBe(4 * 60_000);
  });

  it("stays quiet when the clock moved backwards under us", () => {
    const left = shieldStep(emptyShield(), { kind: "left", at: T0 });
    const back = shieldStep(left.state, { kind: "returned", at: T0 - 10 * 60_000 });
    expect(back.state.awayMs).toBe(0);
  });

  it("ignores a return nobody left for", () => {
    const { state, effect } = shieldStep(emptyShield(), { kind: "returned", at: T0 });
    expect(effect).toBe("none");
    expect(state.awayMs).toBe(0);
  });
});

describe("awayLabel", () => {
  it("rounds to whole minutes", () => {
    expect(awayLabel(4 * 60_000)).toBe("4 min");
    expect(awayLabel(90_000)).toBe("2 min");
  });

  it("breaks an hour out", () => {
    expect(awayLabel(60 * 60_000)).toBe("1 h");
    expect(awayLabel(72 * 60_000)).toBe("1 h 12 min");
  });
});
