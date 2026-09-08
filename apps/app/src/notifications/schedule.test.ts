import { describe, it, expect } from "vitest";
import {
  planNotifications,
  PRACTICE_REMINDER_ID,
  STREAK_REMINDER_ID,
  STRING_REMINDER_ID,
  MANAGED_IDS,
  DEFAULT_SCHEDULE,
} from "./schedule.ts";
import { LOCALES, type Locale } from "../i18n.ts";
import { STRING_OVERDUE_STOP_DAYS, type StringAge } from "../settings/stringAge.ts";
import { dayOf, type PracticeRun } from "../state/history.ts";
import type { NotificationPrefs } from "../state/useNotificationPrefs.ts";

const ALL_ON: NotificationPrefs = {
  practiceReminders: true,
  streakReminders: true,
  stringReminders: true,
  community: true,
};
const ALL_OFF: NotificationPrefs = {
  practiceReminders: false,
  streakReminders: false,
  stringReminders: false,
  community: false,
};
const PRACTICE_ONLY: NotificationPrefs = { ...ALL_OFF, practiceReminders: true };
const STREAK_ONLY: NotificationPrefs = { ...ALL_OFF, streakReminders: true };

// 9am local on a fixed day — before both the practice (18:00) and streak (20:00)
// slots, so "today's slot is still ahead" holds.
const NOW = new Date(2026, 5, 30, 9, 0, 0);

/** A run dated `n` days before NOW at `hour` local (only `date` is read). */
function dayBack(n: number, hour = 10): PracticeRun {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, hour);
  return {
    id: `r-${n}`,
    key: "builtin:test",
    title: "Test",
    date: d.toISOString(),
    kind: "live",
    overall: 90,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
  };
}

const dayString = (d: Date) => dayOf(d.toISOString());
const TODAY = dayString(NOW);
const TOMORROW = dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 1));

describe("planNotifications", () => {
  it("schedules nothing when the local reminders are off", () => {
    expect(planNotifications(ALL_OFF, [], NOW)).toEqual([]);
  });

  it("ignores the community pref (it's server-push, not local)", () => {
    const communityOnly: NotificationPrefs = { ...ALL_OFF, community: true };
    expect(planNotifications(communityOnly, [dayBack(1)], NOW)).toEqual([]);
  });

  it("arms today's practice nudge when you haven't practiced and the slot is ahead", () => {
    const plan = planNotifications(PRACTICE_ONLY, [], NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe(PRACTICE_REMINDER_ID);
    expect(plan[0].kind).toBe("practice");
    expect(dayString(plan[0].at)).toBe(TODAY);
    expect(plan[0].at.getHours()).toBe(DEFAULT_SCHEDULE.practiceHour);
    expect(plan[0].at.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("defers the practice nudge to tomorrow once you've practiced today", () => {
    const plan = planNotifications(PRACTICE_ONLY, [dayBack(0, 8)], NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe(PRACTICE_REMINDER_ID);
    expect(dayString(plan[0].at)).toBe(TOMORROW);
    expect(plan[0].at.getHours()).toBe(DEFAULT_SCHEDULE.practiceHour);
  });

  it("defers the practice nudge to tomorrow when today's slot has already passed", () => {
    const evening = new Date(2026, 5, 30, 19, 0, 0); // past the 18:00 slot, unplayed
    const plan = planNotifications(PRACTICE_ONLY, [], evening);
    expect(plan).toHaveLength(1);
    expect(dayString(plan[0].at)).toBe(TOMORROW);
  });

  it("warns about an at-risk streak and defers the practice nudge so the evening isn't doubled", () => {
    const plan = planNotifications(ALL_ON, [dayBack(1)], NOW); // practiced yesterday, not today
    const streak = plan.find((n) => n.id === STREAK_REMINDER_ID);
    const practice = plan.find((n) => n.id === PRACTICE_REMINDER_ID);
    expect(streak).toBeDefined();
    expect(streak!.kind).toBe("streak");
    expect(streak!.title).toContain("1-day");
    expect(dayString(streak!.at)).toBe(TODAY);
    expect(streak!.at.getHours()).toBe(DEFAULT_SCHEDULE.streakHour);
    // Practice nudge pushed to tomorrow — only one ping tonight.
    expect(practice).toBeDefined();
    expect(dayString(practice!.at)).toBe(TOMORROW);
  });

  it("keeps today's practice nudge when streak reminders are off (no suppression)", () => {
    const plan = planNotifications(PRACTICE_ONLY, [dayBack(1)], NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe(PRACTICE_REMINDER_ID);
    expect(dayString(plan[0].at)).toBe(TODAY);
  });

  it("does not warn about a streak you've already secured today", () => {
    expect(planNotifications(STREAK_ONLY, [dayBack(0, 8), dayBack(1)], NOW)).toEqual([]);
  });

  it("does not warn when there is no active streak to lose", () => {
    expect(planNotifications(STREAK_ONLY, [dayBack(3)], NOW)).toEqual([]);
  });

  it("does not warn once the streak slot has passed (you're already in the app)", () => {
    const lateNight = new Date(2026, 5, 30, 21, 0, 0); // past the 20:00 slot
    expect(planNotifications(STREAK_ONLY, [dayBack(1)], lateNight)).toEqual([]);
  });

  it("treats a freeze-bridged gap as a live streak still worth protecting", () => {
    // Played 2 days ago, missed yesterday — but a freeze covered yesterday.
    const frozen = new Set([dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1))]);
    const plan = planNotifications(STREAK_ONLY, [dayBack(2)], NOW, undefined, frozen);
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe(STREAK_REMINDER_ID);
  });

  it("only ever emits ids it declares as managed", () => {
    const plan = planNotifications(ALL_ON, [dayBack(1)], NOW);
    for (const n of plan) expect(MANAGED_IDS).toContain(n.id);
  });
});

describe("planNotifications — dated events", () => {
  const quiet = (skipNudge: string[] = [], skipAll: string[] = []) => ({
    skipNudge: new Set(skipNudge),
    skipAll: new Set(skipAll),
  });
  const find = (plan: ReturnType<typeof planNotifications>, id: number) =>
    plan.find((n) => n.id === id);

  it("skips tonight's nudge on a lesson evening but still guards the streak", () => {
    // Practiced through yesterday, nothing today: the streak is genuinely at risk.
    const runs = [dayBack(1), dayBack(2)];
    const plan = planNotifications(ALL_ON, runs, NOW, DEFAULT_SCHEDULE, new Set(), quiet([TODAY]));

    const practice = find(plan, PRACTICE_REMINDER_ID);
    expect(practice).toBeDefined();
    expect(dayString(practice!.at)).not.toBe(TODAY); // pushed past the lesson
    // The streak warning is deliberately NOT suppressed: until a recorded lesson
    // counts as practice, silencing it could cost a streak.
    expect(find(plan, STREAK_REMINDER_ID)).toBeDefined();
  });

  it("says nothing at all on a declared day away", () => {
    const runs = [dayBack(1), dayBack(2)];
    const plan = planNotifications(ALL_ON, runs, NOW, DEFAULT_SCHEDULE, new Set(), quiet([], [TODAY]));

    expect(find(plan, STREAK_REMINDER_ID)).toBeUndefined();
    const practice = find(plan, PRACTICE_REMINDER_ID);
    expect(practice && dayString(practice.at)).not.toBe(TODAY);
  });

  it("steps over a whole blocked-out stretch rather than nudging on day one", () => {
    const away: string[] = [];
    for (let i = 0; i < 4; i++) {
      away.push(dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + i)));
    }
    const plan = planNotifications(PRACTICE_ONLY, [], NOW, DEFAULT_SCHEDULE, new Set(), quiet([], away));
    const practice = find(plan, PRACTICE_REMINDER_ID);
    expect(practice).toBeDefined();
    expect(away).not.toContain(dayString(practice!.at));
  });

  it("schedules nothing when the entire horizon is blocked out", () => {
    const away: string[] = [];
    for (let i = 0; i <= 8; i++) {
      away.push(dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + i)));
    }
    const plan = planNotifications(PRACTICE_ONLY, [], NOW, DEFAULT_SCHEDULE, new Set(), quiet([], away));
    expect(find(plan, PRACTICE_REMINDER_ID)).toBeUndefined();
  });

  it("is unchanged when no events are declared", () => {
    const runs = [dayBack(1)];
    const withOut = planNotifications(ALL_ON, runs, NOW, DEFAULT_SCHEDULE, new Set());
    const withEmpty = planNotifications(ALL_ON, runs, NOW, DEFAULT_SCHEDULE, new Set(), quiet());
    expect(withEmpty.map((n) => [n.id, n.at.getTime()])).toEqual(
      withOut.map((n) => [n.id, n.at.getTime()]),
    );
  });
});

describe("planNotifications — string change", () => {
  const NO_QUIET = { skipNudge: new Set<string>(), skipAll: new Set<string>() };
  const quiet = (skipAll: string[]) => ({ skipNudge: new Set<string>(), skipAll: new Set(skipAll) });
  /** Strings changed `age` days before NOW, with a `days`-long interval. */
  const aged = (age: number, days = 120): StringAge => ({
    changedOn: dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - age)),
    intervalDays: days,
  });
  const strings = (plan: ReturnType<typeof planNotifications>) =>
    plan.find((n) => n.id === STRING_REMINDER_ID);

  const plan = (s: StringAge | null, now = NOW, calendar = NO_QUIET) =>
    planNotifications(ALL_ON, [], now, DEFAULT_SCHEDULE, new Set(), calendar, s);

  it("schedules nothing without a recorded change date", () => {
    expect(strings(plan(null))).toBeUndefined();
    expect(strings(plan({ changedOn: null, intervalDays: 120 }))).toBeUndefined();
  });

  it("arms the reminder for the due date on fresh strings", () => {
    const p = strings(plan(aged(10)));
    expect(p).toBeDefined();
    expect(p!.kind).toBe("strings");
    expect(p!.at.getHours()).toBe(DEFAULT_SCHEDULE.stringHour);
    // Changed 10 days ago on a 120-day interval → 110 days out.
    const due = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 110);
    expect(dayString(p!.at)).toBe(dayString(due));
  });

  it("fires today when the set comes due today and the hour is still ahead", () => {
    const p = strings(plan(aged(120)));
    expect(dayString(p!.at)).toBe(TODAY);
    expect(p!.at.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("never schedules in the past once today's hour has gone", () => {
    const afternoon = new Date(2026, 5, 30, 15, 0, 0); // past the 11:00 string hour
    const p = strings(plan(aged(120), afternoon));
    expect(p!.at.getTime()).toBeGreaterThan(afternoon.getTime());
    expect(dayString(p!.at)).not.toBe(TODAY);
  });

  it("stays silent with the string switch off, even on a due set", () => {
    const off = { ...ALL_ON, stringReminders: false };
    expect(
      planNotifications(off, [], NOW, DEFAULT_SCHEDULE, new Set(), NO_QUIET, aged(120)),
    ).not.toContainEqual(expect.objectContaining({ id: STRING_REMINDER_ID }));
  });

  it("plans nothing at all with every switch off — applyPlan must not prompt", () => {
    // A non-empty plan here would send localNotifications.applyPlan to
    // ensurePermission() and raise an OS prompt for someone who wants silence.
    expect(
      planNotifications(ALL_OFF, [], NOW, DEFAULT_SCHEDULE, new Set(), NO_QUIET, aged(120)),
    ).toEqual([]);
  });

  it("says nothing about strings on a declared day away", () => {
    // Due today, but the player is away — the reminder moves off the blackout.
    const p = strings(plan(aged(120), NOW, quiet([TODAY])));
    expect(p && dayString(p.at)).not.toBe(TODAY);
  });

  it("steps over a whole blocked-out stretch rather than reminding on day one", () => {
    const away: string[] = [];
    for (let i = 0; i < 4; i++) {
      away.push(dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + i)));
    }
    const p = strings(plan(aged(120), NOW, quiet(away)));
    expect(p).toBeDefined();
    expect(away).not.toContain(dayString(p!.at));
  });

  it("goes quiet once the reminder has been ignored past the stop window", () => {
    expect(strings(plan(aged(120 + STRING_OVERDUE_STOP_DAYS + 1)))).toBeUndefined();
  });

  it("still asks about a long-dead set the player has only just told us about", () => {
    // Two-year-old strings entered today: never asked, so not yet ignored.
    const p = strings(plan({ ...aged(730), recordedOn: TODAY }));
    expect(p).toBeDefined();
    expect(dayString(p!.at)).toBe(TODAY);
  });

  it("does not silence the practice or streak reminders", () => {
    const p = planNotifications(ALL_ON, [dayBack(1)], NOW, DEFAULT_SCHEDULE, new Set(), NO_QUIET, aged(120));
    expect(p.find((n) => n.id === STREAK_REMINDER_ID)).toBeDefined();
    expect(p.find((n) => n.id === PRACTICE_REMINDER_ID)).toBeDefined();
    expect(strings(p)).toBeDefined();
  });

  it("only ever emits ids it declares as managed", () => {
    const p = planNotifications(ALL_ON, [dayBack(1)], NOW, DEFAULT_SCHEDULE, new Set(), NO_QUIET, aged(120));
    for (const n of p) expect(MANAGED_IDS).toContain(n.id);
  });

  it("stays pure — the same inputs give the same plan", () => {
    const s = aged(119);
    const a = plan(s);
    const b = plan(s);
    expect(a.map((n) => [n.id, n.at.getTime(), n.body])).toEqual(
      b.map((n) => [n.id, n.at.getTime(), n.body]),
    );
  });
});

describe("planNotifications — language", () => {
  const NO_QUIET = { skipNudge: new Set<string>(), skipAll: new Set<string>() };
  const strings: StringAge = {
    changedOn: dayString(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 120)),
    intervalDays: 120,
  };
  const plan = (locale: Locale) =>
    planNotifications(
      ALL_ON,
      [dayBack(1)], // practiced yesterday, not today: every one of the three fires
      NOW,
      DEFAULT_SCHEDULE,
      new Set(),
      NO_QUIET,
      strings,
      locale,
    );

  it("writes every reminder in the app's language", () => {
    // The failure this exists for: a notification never enters the document, so the
    // live DOM translator cannot reach it. A student whose whole app is Russian was
    // getting an English lock screen every evening.
    const ru = plan("ru");
    expect(ru).toHaveLength(3);
    for (const n of ru) {
      expect(n.title).toMatch(/[Ѐ-ӿ]/);
      expect(n.body).toMatch(/[Ѐ-ӿ]/);
    }
  });

  it("says something different in each language it ships", () => {
    const titles = LOCALES.map((l) => plan(l.code).map((n) => `${n.title}|${n.body}`).join("¶"));
    expect(new Set(titles).size).toBe(LOCALES.length);
  });

  it("carries the counts into the translated sentences", () => {
    // Interpolated text is exactly what an exact-match dictionary cannot translate,
    // which is why the counted lines are functions and not strings with a hole in them.
    for (const l of LOCALES) {
      const p = plan(l.code);
      const streak = p.find((n) => n.id === STREAK_REMINDER_ID)!;
      expect(streak.title + streak.body).toContain("1");
      const fresh = p.find((n) => n.id === STRING_REMINDER_ID)!;
      expect(fresh.body).toContain("4"); // ~4 months of wear
    }
  });

  it("falls back to English rather than scheduling nothing", () => {
    const odd = plan("kl" as Locale);
    expect(odd.map((n) => n.title)).toEqual(plan("en").map((n) => n.title));
  });
});
