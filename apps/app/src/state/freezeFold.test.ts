/**
 * The freeze wallet as a fold: the monthly grants (capped), the rest potions
 * drawn from the Hatchery (uncapped), less the days protected — every input a
 * set, so two devices merge without paying anything twice.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { BOOSTS } from "../skins/deep/boosts.ts";
import { emptyGacha, mergeDraws, useGacha, type DrawRec } from "../skins/deep/gacha.ts";
import { restoreOffer, runId, type PracticeRun } from "./history.ts";
import {
  foldFreezes,
  freezeBalance,
  mergePersisted,
  normalizePersisted,
  useGamification,
  type Persisted,
} from "./useGamification.ts";

const anchor = (i: string, t = "2026-09-10T10:00:00.000Z"): DrawRec => ({ i, k: "potion:anchor", t, d: t.slice(0, 10), c: 150 });
const shell = (i: string, t = "2026-09-11T10:00:00.000Z"): DrawRec => ({ i, k: "potion:restShell", t, d: t.slice(0, 10), c: 150 });

function wallet(over: Partial<Persisted> = {}): Persisted {
  return normalizePersisted({ freezeCarry: 0, freezeSince: "", freezeMonths: [], frozenDays: [], ...over });
}

function run(day: number): PracticeRun {
  const date = new Date(2026, 8, day, 19).toISOString();
  return {
    id: runId(date, "builtin:minuet_g", 80),
    key: "builtin:minuet_g",
    title: "Minuet in G",
    date,
    kind: "live",
    overall: 80,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
  };
}

beforeEach(() => {
  useGamification.setState({ ...normalizePersisted(null), celebrations: [] });
  useGacha.setState(emptyGacha());
});

describe("rest potions and the freeze bank", () => {
  it("adds an Anchor's three rest days and a Rest Shell's one on top of the grants", () => {
    const w = wallet({ freezeMonths: ["2026-09"] });
    expect(freezeBalance(w, [])).toBe(1);
    expect(freezeBalance(w, [anchor("a")])).toBe(4);
    expect(freezeBalance(w, [anchor("a"), shell("s")])).toBe(5);
  });

  it("spends a used freeze from the grants first, then from the charges", () => {
    const w = wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12"] });
    expect(foldFreezes(w)).toEqual({ bank: 0, charged: 0 });
    expect(freezeBalance(w, [anchor("a")])).toBe(3);
    const twice = wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12", "2026-09-13"] });
    expect(foldFreezes(twice)).toEqual({ bank: 0, charged: 1 });
    expect(freezeBalance(twice, [anchor("a")])).toBe(2);
    expect(freezeBalance(twice, [])).toBe(0);
  });

  it("counts the same draw once when two devices merge it", () => {
    const phone = [anchor("a")];
    const ipad = [anchor("a")];
    expect(freezeBalance(wallet(), mergeDraws(phone, ipad))).toBe(3);
    // …and a day both devices protected is one day.
    const a = wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12"] });
    const b = wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12"] });
    expect(freezeBalance(mergePersisted(a, b), mergeDraws(phone, ipad))).toBe(3);
  });

  it("caps the monthly grants at three on their own, never the charges", () => {
    const five = wallet({ freezeMonths: ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09"] });
    expect(foldFreezes(five).bank).toBe(3);
    expect(freezeBalance(five, [anchor("a"), anchor("b")])).toBe(9);
    // A month's grant lands only while the bank is below the cap: three banked,
    // one spent, the next month refills it.
    const refilled = wallet({ freezeMonths: ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09"], frozenDays: ["2026-08-20"] });
    expect(foldFreezes(refilled).bank).toBe(3);
  });

  it("lets the prompt spend a rest day the potions paid for, and shows what is left", () => {
    // September's grant was spent on the 12th; an Anchor is the only thing left.
    useGamification.getState().hydrate(wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12"] }));
    useGacha.setState({ ...emptyGacha(), draws: [anchor("a")] });
    const runs = [16, 17].map(run);
    const now = new Date(2026, 8, 19, 12);
    const offer = restoreOffer(runs, new Set(["2026-09-12"]), 3, now)!;
    expect(offer.days).toEqual(["2026-09-18"]);
    useGamification.getState().restoreStreak(offer);
    const s = useGamification.getState();
    expect(s.frozenDays).toContain("2026-09-18");
    expect(s.freezes).toBe(0); // the grant bank, for builds that read it
    expect(freezeBalance(s, useGacha.getState().draws)).toBe(2);
    // Without the potion the same restore is refused: the bank is empty.
    useGacha.setState(emptyGacha());
    useGamification.getState().hydrate(wallet({ freezeMonths: ["2026-09"], frozenDays: ["2026-09-12"] }));
    useGamification.getState().restoreStreak(offer);
    expect(useGamification.getState().frozenDays).toEqual(["2026-09-12"]);
  });

  it("promises on the cards what the fold pays", () => {
    expect(BOOSTS["potion:restShell"].n).toBe(1);
    expect(BOOSTS["potion:restShell"].blurb).toBe("1 rest day");
    expect(BOOSTS["potion:anchor"].n).toBe(3);
    expect(BOOSTS["potion:anchor"].blurb).toBe("3 rest days");
  });
});

describe("an echo from a build without the fold", () => {
  // This build, on the phone: September's grant and one of the Anchor's three
  // charges spent on two rest days, two of the Anchor left. The carry rolled
  // to a year back, as sync() leaves it.
  const device = wallet({ freezeSince: "2025-09-01", freezeMonths: ["2026-09"], frozenDays: ["2026-09-13", "2026-09-12"] });
  const draws = [anchor("a")];
  // The iPad, still on a build before the fold, pulled that copy (the grant
  // bank at 0, the second restore's stamp) and carried on from the balance
  // alone: it cannot see the Anchor or the charge against it.
  const echoAfter = (over: Partial<Persisted>) =>
    normalizePersisted({ freezes: 0, freezeMonth: "2026-09", freezesSpentAt: "2026-09-14T09:00:00.000Z", frozenDays: ["2026-09-13", "2026-09-12"], ...over });

  it("cannot refund the charge by spending a later grant", () => {
    expect(freezeBalance(device, draws)).toBe(2);
    // October's grant, spent on the 4th: the echo's 0 is the grant bank, and it
    // is later than the phone's carry. Reading it as the starting point would
    // start the fold with nothing charged — the Anchor back to three.
    const echo = echoAfter({ freezeMonth: "2026-10", freezesSpentAt: "2026-10-05T09:00:00.000Z", frozenDays: ["2026-10-04", "2026-09-13", "2026-09-12"] });
    for (const m of [mergePersisted(device, echo), mergePersisted(echo, device)]) {
      expect(foldFreezes(m)).toEqual({ bank: 0, charged: 1 });
      expect(freezeBalance(m, draws)).toBe(2);
    }
  });

  it("keeps the charge standing beside a grant it drew and did not spend", () => {
    const echo = echoAfter({ freezes: 1, freezeMonth: "2026-10" });
    for (const m of [mergePersisted(device, echo), mergePersisted(echo, device)]) {
      expect(foldFreezes(m)).toEqual({ bank: 1, charged: 1 });
      expect(freezeBalance(m, draws)).toBe(3);
    }
  });

  it("carries both when its spend day holds a bank and a charge", () => {
    // October and November drawn, one spent in November: at its spend day the
    // account holds one grant and owes the Anchor one charge, at once.
    const echo = echoAfter({ freezes: 1, freezeMonth: "2026-11", freezesSpentAt: "2026-11-06T09:00:00.000Z", frozenDays: ["2026-11-05", "2026-09-13", "2026-09-12"] });
    for (const m of [mergePersisted(device, echo), mergePersisted(echo, device)]) {
      expect(m.freezeSince).toBe("2026-11-06");
      expect(m.freezeCarry).toBe(1);
      expect(m.freezeCharged).toBe(1);
      expect(freezeBalance(m, draws)).toBe(3);
    }
  });
});

describe("the carry", () => {
  it("reads a snapshot from before the fold back to the balance it held", () => {
    expect(normalizePersisted({ freezes: 2, freezeMonth: "2026-09" }).freezes).toBe(2);
    expect(normalizePersisted({ freezes: 3, freezeMonth: "2026-09" }).freezes).toBe(3);
    const spent = normalizePersisted({
      freezes: 1, freezesSpentAt: "2026-09-05T09:00:00.000Z", freezeMonth: "2026-09", frozenDays: ["2026-09-04"],
    });
    expect(spent.freezeSince).toBe("2026-09-05");
    expect(spent.freezes).toBe(1);
    // A grant drawn after the last spend is re-played from the month list, so it
    // comes off the carry — the balance reads back the same either way.
    const later = normalizePersisted({
      freezes: 2, freezesSpentAt: "2026-08-20T09:00:00.000Z", freezeMonth: "2026-09", frozenDays: ["2026-08-19"],
    });
    expect(later.freezeCarry).toBe(1);
    expect(later.freezes).toBe(2);
  });

  it("rolls records older than a year into the carry without moving the bank", () => {
    useGamification.getState().hydrate(wallet({ freezeMonths: ["2025-03", "2025-04"], frozenDays: ["2025-04-10"] }));
    useGamification.getState().sync([], new Date(2026, 8, 19, 12));
    const s = useGamification.getState();
    expect(s.freezeSince).toBe("2025-09-01");
    expect(s.freezeCarry).toBe(1); // two grants, one spend, as of the cutoff
    expect(s.freezeMonths).toEqual(["2026-09"]); // this month's grant, the old ones folded
    expect(s.freezes).toBe(2);
    expect(s.freezeMonth).toBe("2026-09");
  });

  it("takes the fuller of two carries at the same day, but not one that is merely short a spend", () => {
    // Both copies rolled to the same cutoff. The phone skipped a month: one
    // banked against the iPad's two — the iPad's is the fuller picture.
    const cutoff = { freezeSince: "2025-09-01", freezeMonths: ["2026-09"] };
    const skipped = wallet({ ...cutoff, freezeCarry: 1 });
    const drew = wallet({ ...cutoff, freezeCarry: 2 });
    expect(mergePersisted(skipped, drew).freezeCarry).toBe(2);
    expect(mergePersisted(drew, skipped).freezeCarry).toBe(2);
    // The iPad bought two days back in August 2025 that the phone never saw;
    // its carry is the smaller for it, and the spends are still on its list.
    // Larger is not fuller here: the phone's copy is the one short of a fact.
    const spent = wallet({ ...cutoff, freezeCarry: 0, freezeCharged: 1, frozenDays: ["2025-08-11", "2025-08-10"] });
    const unaware = wallet({ ...cutoff, freezeCarry: 1 });
    for (const m of [mergePersisted(spent, unaware), mergePersisted(unaware, spent)]) {
      expect(m.freezeCarry).toBe(0);
      expect(m.freezeCharged).toBe(1);
      expect(m.freezes).toBe(1); // September's grant alone
    }
  });

  it("carries a bank and the charges it stands beside, so a refill after a potion charge survives the roll", () => {
    // May 2025's grant and two rest days — the second paid by an Anchor — then
    // June and July refill the bank: two banked, one charged, as of the cutoff.
    const w = wallet({ freezeMonths: ["2025-05", "2025-06", "2025-07"], frozenDays: ["2025-05-11", "2025-05-10"] });
    expect(foldFreezes(w)).toEqual({ bank: 2, charged: 1 });
    expect(freezeBalance(w, [anchor("a", "2025-05-01T10:00:00.000Z")])).toBe(4);
    useGamification.getState().hydrate(w);
    useGamification.getState().sync([], new Date(2026, 8, 19, 12));
    const s = useGamification.getState();
    expect(s.freezeSince).toBe("2025-09-01");
    expect(s.freezeCarry).toBe(2);
    expect(s.freezeCharged).toBe(1);
    // …and the fold reads on from both: September's grant fills the bank, the
    // charge still stands against the Anchor.
    expect(foldFreezes(s)).toEqual({ bank: 3, charged: 1 });
    expect(s.freezes).toBe(3);
    expect(freezeBalance(s, [anchor("a", "2025-05-01T10:00:00.000Z")])).toBe(5);
  });
});
