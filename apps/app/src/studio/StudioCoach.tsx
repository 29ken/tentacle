/**
 * Coach — the room that decides for you.
 *
 * The session that never happens usually dies in the doorway. You open the app
 * tired, five equal tools look back at you, and choosing between them is a
 * decision you don't have left — so you put the instrument down. This room
 * removes the choice: one instruction, stated plainly, with the reason
 * underneath it.
 *
 * The reason is the whole design. "Do slow scales" is a chore handed down by an
 * app; "bar 12 has been your weakest in four of the last five takes" is an
 * argument, and an argument can be agreed with — or overruled, which is why the
 * alternatives sit right there under it, one tap away. A coach you can't
 * overrule is a boss, and people quietly stop showing up for a boss.
 *
 * Everything it says comes from studioCoach, which reads only what the app
 * genuinely knows. When there's no strong signal it recommends playing
 * something you love, and means it.
 */
import { ArrowLeftIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import type { CoachAction } from "./studioCoach.ts";
import { EmptySet, type StudioLayoutProps } from "./studioParts.tsx";
import { formatSpan } from "../state/studioTime.ts";
import { useTf } from "../i18n.ts";

/** The studio openers an action maps onto. Kept here rather than in the pure
 *  module so the decision stays testable without React in the room. */
function useRun(p: StudioLayoutProps) {
  return (a: CoachAction) => {
    const t = a.target;
    if (t.kind === "step") return p.onStartStep(t.step);
    if (t.kind === "piece") return p.onResumePiece?.(t.group);
    if (t.kind === "tool") {
      const tool = p.tools.find((x) => x.label === t.tool);
      if (tool) return p.onLaunch(tool);
      return;
    }
    if (t.kind === "class") return p.onOpenClass?.(t.classId);
    // "free" — the library is where playing something you love starts.
    const find = p.tools.find((x) => x.onOpen === "onFindMusic");
    if (find) p.onLaunch(find);
  };
}

export function StudioCoach(p: StudioLayoutProps) {
  const tf = useTf();
  const run = useRun(p);
  const [first, ...rest] = p.coach;
  // Three alternatives at most. A list of six is the decision we just removed,
  // handed back in smaller type.
  const alts = rest.slice(0, 3);

  if (!first) {
    // Unreachable — coachActions always ends with something to play — but a
    // room with nothing in it should still be a room.
    return (
      <div className="studio studio-coach">
        <EmptySet onEdit={p.onEditSet} />
      </div>
    );
  }

  return (
    <div className="studio studio-coach">
      <header className="coach-top">
        <span className="coach-hello">
          {p.onBreak ? "On a break" : p.todayMs > 0 ? `${formatSpan(p.todayMs)} in today` : "Nothing on the clock yet today"}
        </span>
        {p.streak > 0 && (
          <span className="coach-streak" title={tf("{n} day streak", { n: p.streak })}>
            <StreakFlame streak={p.streak} size={18} />
            {p.streak}
          </span>
        )}
      </header>

      {/* The instruction. Deliberately the only thing at full size on the
          page — if two things are big, you're choosing again. */}
      <section className="coach-card">
        <span className="coach-kicker">Do this next</span>
        <h1 className="coach-title">{first.title}</h1>
        <p className="coach-reason">{first.reason}</p>
        <button className="coach-go" onClick={() => run(first)}>
          <PlayIcon />
          {first.minutes ? `Start — ${first.minutes} min` : "Start"}
        </button>
      </section>

      {alts.length > 0 && (
        <section className="coach-alts">
          <h2 className="coach-alts-head">Not tonight? Try</h2>
          <ul className="coach-alt-list">
            {alts.map((a) => (
              <li key={a.id}>
                <button className="coach-alt" onClick={() => run(a)}>
                  <span className="coach-alt-title">{a.title}</span>
                  <span className="coach-alt-reason">{a.reason}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="coach-foot">
        <button className="text-btn" onClick={p.onEditSet}>
          Edit today's set
        </button>
        <div className="studio-head-actions">
          {!p.onBreak && (
            <button className="studio-break-btn" onClick={p.onBreakStart}>
              <PauseIcon />
              Break
            </button>
          )}
          <button className="studio-leave-btn" onClick={p.onLeave}>
            <ArrowLeftIcon />
            Leave
          </button>
        </div>
      </div>
    </div>
  );
}
