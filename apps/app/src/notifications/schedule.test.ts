import { describe, it, expect } from "vitest";
import {
  planNotifications,
  PRACTICE_REMINDER_ID,
  STREAK_REMINDER_ID,
  MANAGED_IDS,
  DEFAULT_SCHEDULE,
} from "./schedule.ts";
import { dayOf, type PracticeRun } from "../state/history.ts";
import type { NotificationPrefs } from "../state/useNotificationPrefs.ts";

const ALL_ON: NotificationPrefs = {
  practiceReminders: true,
  streakReminders: true,
  community: true,
};
const PRACTICE_ONLY: NotificationPrefs = {
  practiceReminders: true,
  streakReminders: false,
  community: false,
};
const STREAK_ONLY: NotificationPrefs = {
  practiceReminders: false,
  streakReminders: true,
  community: false,
};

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
  it("schedules nothing when both local reminders are off", () => {
    expect(planNotifications({ ...ALL_ON, practiceReminders: false, streakReminders: false }, [], NOW))
      .toEqual([]);
  });

  it("ignores the community pref (it's server-push, not local)", () => {
    const communityOnly: NotificationPrefs = {
      practiceReminders: false,
      streakReminders: false,
      community: true,
    };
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
