import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  shouldShowSupportNote,
  noteFor,
  offersOptOut,
  EMPTY_LEDGER,
  MAX_SHOWN,
  SUPPORT_NOTES,
  FIRST_SESSIONS,
  REPEAT_SESSIONS,
  MIN_ACCOUNT_DAYS,
  GAP_DAYS,
  READ_QUIET_DAYS,
  type SupportNoteContext,
  type SupportNoteLedger,
} from "./supportNote.ts";

const DAY = 86_400_000;
const T0 = 1_700_000_000_000; // fixed clock; Date.now() never enters the policy

/** An account that has cleared every gate — each test spoils exactly one thing. */
function eligible(over: Partial<SupportNoteContext> = {}): SupportNoteContext {
  return {
    now: T0,
    signedIn: true,
    adult: true,
    inClass: false,
    accountCreated: T0 - 30 * DAY,
    ledger: { ...EMPTY_LEDGER, sessions: FIRST_SESSIONS },
    ...over,
  };
}

describe("who is never asked", () => {
  it("shows for a settled adult account", () => {
    expect(shouldShowSupportNote(eligible())).toBe(true);
  });

  it("never asks when signed out", () => {
    expect(shouldShowSupportNote(eligible({ signedIn: false }))).toBe(false);
  });

  it("never asks someone not known to be an adult", () => {
    // Fail closed: `adult` false covers both "a child" and "we can't tell".
    expect(shouldShowSupportNote(eligible({ adult: false }))).toBe(false);
  });

  it("never asks inside a classroom", () => {
    expect(shouldShowSupportNote(eligible({ inClass: true }))).toBe(false);
  });

  it("never asks when the account age can't be read", () => {
    expect(shouldShowSupportNote(eligible({ accountCreated: null }))).toBe(false);
  });
});

describe("the note has to be earned", () => {
  it("waits out the account-age floor however much they practise", () => {
    const ctx = eligible({
      accountCreated: T0 - (MIN_ACCOUNT_DAYS - 1) * DAY,
      ledger: { ...EMPTY_LEDGER, sessions: 500 },
    });
    expect(shouldShowSupportNote(ctx)).toBe(false);
  });

  it("waits for real sessions however old the account is", () => {
    const ctx = eligible({
      accountCreated: T0 - 3 * 365 * DAY,
      ledger: { ...EMPTY_LEDGER, sessions: FIRST_SESSIONS - 1 },
    });
    expect(shouldShowSupportNote(ctx)).toBe(false);
  });

  it("asks more of a repeat than of the first", () => {
    const shown = [T0 - (GAP_DAYS[0]! + 1) * DAY];
    const short: SupportNoteLedger = { ...EMPTY_LEDGER, shown, sessions: REPEAT_SESSIONS - 1 };
    expect(shouldShowSupportNote(eligible({ ledger: short }))).toBe(false);
    expect(
      shouldShowSupportNote(eligible({ ledger: { ...short, sessions: REPEAT_SESSIONS } })),
    ).toBe(true);
  });
});

describe("silence between appearances", () => {
  it("holds the gap even with the sessions banked", () => {
    const ledger: SupportNoteLedger = {
      ...EMPTY_LEDGER,
      shown: [T0 - (GAP_DAYS[0]! - 1) * DAY],
      sessions: 999,
    };
    expect(shouldShowSupportNote(eligible({ ledger }))).toBe(false);
  });

  it("lengthens the gap after the second showing", () => {
    const twice = (days: number): SupportNoteLedger => ({
      ...EMPTY_LEDGER,
      shown: [T0 - 400 * DAY, T0 - days * DAY],
      sessions: 999,
    });
    expect(shouldShowSupportNote(eligible({ ledger: twice(GAP_DAYS[1]! - 1) }))).toBe(false);
    expect(shouldShowSupportNote(eligible({ ledger: twice(GAP_DAYS[1]! + 1) }))).toBe(true);
  });

  it("goes quiet for a year once the page has been opened", () => {
    const read = (days: number): SupportNoteLedger => ({
      ...EMPTY_LEDGER,
      read: T0 - days * DAY,
      sessions: 999,
    });
    expect(shouldShowSupportNote(eligible({ ledger: read(READ_QUIET_DAYS - 1) }))).toBe(false);
    expect(shouldShowSupportNote(eligible({ ledger: read(READ_QUIET_DAYS + 1) }))).toBe(true);
  });
});

describe("it retires", () => {
  it("stops for good at the lifetime cap", () => {
    const ledger: SupportNoteLedger = {
      ...EMPTY_LEDGER,
      shown: Array.from({ length: MAX_SHOWN }, (_, i) => T0 - (900 - i * 100) * DAY),
      sessions: 999,
    };
    expect(shouldShowSupportNote(eligible({ ledger }))).toBe(false);
  });

  it("honours the switch immediately", () => {
    const ledger: SupportNoteLedger = { ...EMPTY_LEDGER, off: true, sessions: 999 };
    expect(shouldShowSupportNote(eligible({ ledger }))).toBe(false);
  });
});

describe("cadence over a practising lifetime", () => {
  /**
   * The guarantee worth stating as a test: someone who practises every single
   * day for three years — the heaviest user there is, and the one a badly-tuned
   * nudge would punish most — sees this note three times, roughly twice a year.
   */
  it("shows three times in three years of daily practice", () => {
    let ledger: SupportNoteLedger = { ...EMPTY_LEDGER };
    const created = T0;
    const days: number[] = [];

    for (let d = 0; d < 3 * 365; d++) {
      const now = created + d * DAY;
      ledger = { ...ledger, sessions: ledger.sessions + 1 }; // one session a day
      const ctx: SupportNoteContext = {
        now,
        signedIn: true,
        adult: true,
        inClass: false,
        accountCreated: created,
        ledger,
      };
      if (shouldShowSupportNote(ctx)) {
        days.push(d);
        ledger = { ...ledger, shown: [...ledger.shown, now], sessions: 0 };
      }
    }

    expect(days).toEqual([MIN_ACCOUNT_DAYS, MIN_ACCOUNT_DAYS + GAP_DAYS[0]!, MIN_ACCOUNT_DAYS + GAP_DAYS[0]! + GAP_DAYS[1]!]);
    expect(days.length).toBe(MAX_SHOWN);
  });

  it("never repeats itself: one distinct note per appearance", () => {
    const seen = new Set(Array.from({ length: MAX_SHOWN }, (_, i) => noteFor(i).title));
    expect(seen.size).toBe(MAX_SHOWN);
    expect(SUPPORT_NOTES.length).toBeGreaterThanOrEqual(MAX_SHOWN);
  });

  it("clamps the copy rather than running off the end", () => {
    expect(noteFor(99)).toEqual(SUPPORT_NOTES[SUPPORT_NOTES.length - 1]);
    expect(noteFor(-1)).toEqual(SUPPORT_NOTES[0]);
  });

  it("offers the permanent out only to someone who has seen it before", () => {
    expect(offersOptOut({ ...EMPTY_LEDGER, shown: [T0] })).toBe(false);
    expect(offersOptOut({ ...EMPTY_LEDGER, shown: [T0, T0] })).toBe(true);
  });
});

describe("the banner yields to the skill check", () => {
  it("asks the diagnostic store at fire time, not the render it was armed in", () => {
    // The note is armed when a session summary closes and drops in 900 ms later,
    // and the skill check can land inside that gap — its own fetch is usually
    // still in flight when a session ends. A `useDiagnostic()` value closed over
    // by the effect is the pre-fetch snapshot ("nothing coming"), so the note
    // drops into the slot the skill check has just taken, both banners hang from
    // the same 8px below the safe area, and recordShown banks one of the three
    // appearances this account gets in its lifetime. Only a read off the store
    // inside the timeout can see the answer that arrived.
    const src = readFileSync(new URL("./SupportNote.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/shouldShowDiagnostic\(useDiagnostic\.getState\(\)\)/);
    // …and there is no component harness here, so the other half of the guard is
    // that nothing subscribes to the whole store to feed it.
    expect(src).not.toMatch(/shouldShowDiagnostic\(diag\)/);
  });
});
