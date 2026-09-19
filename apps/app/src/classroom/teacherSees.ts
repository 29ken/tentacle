/**
 * What a student is told, before they ask to join a class, about what the
 * teacher will see of them.
 *
 * The roster (`GET /classrooms/{id}/students`) shows a teacher every active
 * student's practice minutes per day over the last two weeks, the 7-day sum,
 * the lifetime total and how long since they last practised — drawn from the
 * account's practice_minutes, which count ALL practice, not only work set in
 * this class. A student joining on a code had no way of knowing that. This
 * sentence is shown on the join form and again on the waiting-for-approval
 * card, and it must stay true to what the roster shows: widen the roster and
 * widen this.
 *
 * One constant, so the two screens cannot drift apart and so the dictionary
 * test below can prove every locale carries it (a .ts constant is outside the
 * JSX scan the dictionary coverage test does).
 */
export const TEACHER_SEES_PRACTICE =
  "Your teacher will see how many minutes you practise each day and when you last practised — including practice outside this class.";
