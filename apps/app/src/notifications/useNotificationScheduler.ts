/**
 * Mount once (in App): keeps the OS reminder queue in step with practice history
 * and the user's notification opt-ins.
 *
 * It re-plans whenever runs or the prefs change, and again every time the app
 * returns to the foreground — that resume tick is what lets "you've already
 * practiced today" quietly re-arm the nudge for tomorrow without the user ever
 * opening Settings. Inert on web / in tests: applyPlan no-ops off native.
 */
import { useEffect } from "react";
import { appLocale, useLocale } from "../i18n.ts";
import { calendarQuiet } from "../student/eventDates.ts";
import { useHistory } from "../state/useHistory.ts";
import { useNotificationPrefs } from "../state/useNotificationPrefs.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStudentEvents } from "../state/useStudentEvents.ts";
import { useStringAge } from "../state/useStringAge.ts";
import { planNotifications } from "./schedule.ts";
import { applyPlan } from "./localNotifications.ts";

export function useNotificationScheduler(): void {
  const runs = useHistory((s) => s.runs);
  // One scalar that changes iff any local-reminder opt-in flips → re-runs the
  // effect without depending on the store's method identities.
  const prefsTick = useNotificationPrefs(
    (s) => `${s.practiceReminders}|${s.streakReminders}|${s.stringReminders}`,
  );
  // Re-plan when the player's dated events change (a lesson day added, a
  // holiday declared) — otherwise the queue keeps yesterday's assumptions.
  const eventsTick = useStudentEvents((s) => s.events.length);
  // Re-plan the moment the player records (or clears) a string-change date,
  // rather than leaving a stale reminder armed until the next foreground.
  const stringsTick = useStringAge((s) => `${s.changedOn}|${s.intervalDays}|${s.recordedOn}`);
  // The armed reminders carry their wording with them — the OS drew it long before the
  // app is opened again — so switching language has to re-write the queue, not just the
  // screen. Without this the student who moves the app to Russian keeps getting the
  // English lock screen until something else happens to re-plan.
  const locale = useLocale((s) => s.locale);

  useEffect(() => {
    const reschedule = () => {
      const prefs = useNotificationPrefs.getState();
      const frozen = new Set(useGamification.getState().frozenDays);
      const now = new Date();
      const calendar = calendarQuiet(useStudentEvents.getState().events, now);
      const { changedOn, intervalDays, recordedOn } = useStringAge.getState();
      void applyPlan(
        planNotifications(
          prefs,
          useHistory.getState().runs,
          now,
          undefined,
          frozen,
          calendar,
          { changedOn, intervalDays, recordedOn },
          appLocale(),
        ),
      );
    };
    reschedule();

    if (typeof document === "undefined") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") reschedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [runs, prefsTick, eventsTick, stringsTick, locale]);
}
