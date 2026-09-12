/**
 * Focus — the room with everything put away.
 *
 * One dial, one action, and nothing else asking to be read. The practice clock
 * is the numerals; the ring around it is your position in today's set, so the
 * single most-glanced-at object on the screen answers both "how long have I
 * been at this" and "how much is left" without a second widget. Underneath sits
 * exactly one button: the step you're actually on.
 *
 * The tool shelf and the room aren't gone — they're behind a sheet you pull up
 * when you want them. That is the whole idea of this shape: practising is the
 * foreground, and the app is somewhere you go looking for, not something laid
 * out around your playing. It's the layout for a player who finds the lobby's
 * stat header a distraction from a lesson's worth of scales.
 */
import { useState } from "react";
import { ArrowLeftIcon, CheckIcon, PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { StreakFlame } from "../quests/widgets.tsx";
import { clockParts } from "./studioStats.ts";
import { StudioRoom } from "./StudioRoom.tsx";
import { EmptySet, ToolButton, stepSub, type StudioLayoutProps } from "./studioParts.tsx";
import { stepTitle } from "../state/usePracticeSet.ts";
import { formatSpan } from "../state/studioTime.ts";
import { useBackButton } from "../ui/hardwareBack.ts";
import { useTf } from "../i18n.ts";

/** The circumference the progress arc is drawn on (r = 46 in a 100-box). */
const R = 46;
const C = 2 * Math.PI * R;

/**
 * The clock, ringed by today's progress. The arc is drawn from the set, not
 * from time: an arc that filled with minutes would be a bar with no end, since
 * the studio has no daily target to close it. With no set at all the ring stays
 * a quiet track — a full circle would be claiming a completion nobody earned.
 */
function FocusDial({
  todayMs,
  done,
  total,
  holding,
  onBreak,
}: {
  todayMs: number;
  done: number;
  total: number;
  holding: boolean;
  onBreak: boolean;
}) {
  const tf = useTf();
  const clock = clockParts(todayMs);
  const frac = total > 0 ? done / total : 0;
  const label =
    total > 0 ? `${done} of ${total} steps done` : "Free practice — no set today";

  return (
    <div
      className={["focus-dial", onBreak ? "is-break" : holding ? "is-holding" : ""].join(" ")}
    >
      <svg viewBox="0 0 100 100" className="focus-dial-svg" aria-hidden="true">
        <circle className="focus-dial-track" cx="50" cy="50" r={R} />
        {frac > 0 && (
          <circle
            className="focus-dial-arc"
            cx="50"
            cy="50"
            r={R}
            strokeDasharray={`${C * frac} ${C}`}
          />
        )}
      </svg>
      <div className="focus-dial-in">
        <span className="focus-dial-time" role="timer" aria-label={tf("Practised today: {time}", { time: formatSpan(todayMs) })}>
          {/* The trailing unit is quieter than the leading one: at a glance the
              dial should say "48 minutes", with the seconds available to anyone
              who looks twice — not "4800". */}
          {clock.h > 0 ? (
            <>
              {clock.h}
              <em>h</em>
              <span className="focus-dial-rest">{String(clock.m).padStart(2, "0")}</span>
            </>
          ) : (
            <>
              {clock.m}
              <em>m</em>
              <span className="focus-dial-rest">{String(clock.s).padStart(2, "0")}</span>
            </>
          )}
        </span>
        <span className="focus-dial-cap">
          {onBreak ? "On a break" : holding ? "Paused — play to resume" : label}
        </span>
      </div>
    </div>
  );
}

/** A pull-up sheet for the things this layout keeps out of the way. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useBackButton(onClose); // Android Back closes the sheet, like the scrim
  return (
    <div className="focus-sheet-wrap" role="dialog" aria-modal="true" aria-label={title}>
      <button className="focus-scrim" aria-label="Close" onClick={onClose} />
      <div className="focus-sheet">
        <div className="focus-sheet-head">
          <h2 className="focus-sheet-title">{title}</h2>
          <button className="text-btn" onClick={onClose}>
            Done
          </button>
        </div>
        <div className="focus-sheet-body">{children}</div>
      </div>
    </div>
  );
}

export function StudioFocus(p: StudioLayoutProps) {
  const tf = useTf();
  const [sheet, setSheet] = useState<null | "tools" | "room">(null);
  const completed = p.steps.filter((s) => p.done.includes(s.id)).length;
  // Everyone in the room who isn't the owner — the only social fact this layout
  // shows without being asked, and only as a count.
  const watching = p.room ? Math.max(0, p.room.occupants.filter((o) => o.role !== "owner").length) : 0;

  return (
    <div className="studio studio-focus-layout">
      <div className="focus-stage">
        <FocusDial
          todayMs={p.todayMs}
          done={completed}
          total={p.steps.length}
          holding={p.holding}
          onBreak={p.onBreak}
        />

        {/* The one action. A step you can start without choosing anything —
            or, when the set is done, the sentence that says so and nothing
            more. */}
        {p.next ? (
          <button className="focus-next" onClick={() => p.onStartStep(p.next!)}>
            <span className="focus-next-kicker">Up next</span>
            <span className="focus-next-title">{stepTitle(p.next)}</span>
            <span className="focus-next-sub">{stepSub(p.next)}</span>
            <span className="focus-next-go">
              <PlayIcon />
              Start
            </span>
          </button>
        ) : p.steps.length ? (
          <div className="focus-done">
            <span className="focus-done-dot" aria-hidden="true">
              <CheckIcon />
            </span>
            <b>That's the set.</b>
            <span>
              {p.streak > 0 ? `${p.streak} day streak intact.` : "Play on for as long as you like."}
            </span>
            <button className="text-btn" onClick={p.onEditSet}>
              Edit today's set
            </button>
          </div>
        ) : (
          <div className="focus-done">
            <EmptySet onEdit={p.onEditSet} />
          </div>
        )}
      </div>

      {/* The quiet rail. Everything the other layouts spread across the page is
          reachable from here, and nothing is shown until it's asked for. */}
      <div className="focus-rail">
        <button className="focus-rail-btn" onClick={() => setSheet("tools")}>
          Tools
        </button>
        {p.streak > 0 && (
          <span className="focus-rail-streak" title={tf("{n} day practice streak", { n: p.streak })}>
            <StreakFlame streak={p.streak} size={18} />
            {p.streak}
          </span>
        )}
        {p.shared && (
          <button className="focus-rail-btn" onClick={() => setSheet("room")}>
            {watching > 0 ? `${watching} watching` : "Room"}
          </button>
        )}
        {!p.onBreak && (
          <button className="focus-rail-btn" onClick={p.onBreakStart}>
            <PauseIcon />
            Break
          </button>
        )}
        <button className="focus-rail-btn is-leave" onClick={p.onLeave}>
          <ArrowLeftIcon />
          Leave
        </button>
      </div>

      {sheet === "tools" && (
        <Sheet title="Tools" onClose={() => setSheet(null)}>
          <div className="studio-chips focus-sheet-tools">
            {p.tools.map((t) => (
              <ToolButton
                key={t.label}
                tool={t}
                onLaunch={(tool) => {
                  setSheet(null);
                  p.onLaunch(tool);
                }}
              />
            ))}
          </div>
        </Sheet>
      )}

      {sheet === "room" && (
        <Sheet title="Your room" onClose={() => setSheet(null)}>
          {p.room ? (
            <StudioRoom room={p.room} onComment={p.onComment} />
          ) : (
            <p className="hint">
              {p.signedIn
                ? "Sharing your studio — others can drop in to watch."
                : "Sign in to share your studio with others."}
            </p>
          )}
        </Sheet>
      )}
    </div>
  );
}
