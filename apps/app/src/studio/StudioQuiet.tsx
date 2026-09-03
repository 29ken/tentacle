/**
 * Quiet — the room with no numbers in it.
 *
 * Measurement helps most people and harms some, and the ones it harms are
 * usually the ones who need the practice room most: the perfectionist who plays
 * worse the moment a score appears, the returning adult who finds a 61%
 * humiliating, the kid whose streak became one more thing to fail at. For them
 * every other layout here — clock, ring, chart, chain, coach — is a small
 * ongoing accusation, and the app's honest options are to keep insisting or to
 * get out of the way.
 *
 * This gets out of the way. There is no clock on this page, no percentage, no
 * streak, no chart, no count of anything: the studio's timer still runs, and
 * the day is still banked exactly as it is everywhere else — you simply aren't
 * shown it while you play. What's left is what you're about to do and a way to
 * begin, framed as a ritual rather than a target, because "tune, then start
 * where it's easy" is an instruction you can follow on a bad day and "48
 * minutes, 95% focus" is not.
 *
 * The rule for anyone editing this file: **no digits.** If a number would help,
 * it belongs in one of the other eight rooms.
 */
import { ArrowLeftIcon, PauseIcon } from "../ui/icons.tsx";
import { stepTitle } from "../state/usePracticeSet.ts";
import { stepSub, type StudioLayoutProps } from "./studioParts.tsx";

/** A different opening line through the day — the room should feel like it
 *  noticed you arrived, without measuring anything about it. */
function opening(hour: number): string {
  if (hour < 5) return "The house is asleep. Play softly.";
  if (hour < 12) return "Morning. Your hands are cold — start slower than feels necessary.";
  if (hour < 18) return "Afternoon. Nothing here is being counted.";
  if (hour < 22) return "Evening. Whatever kind of day it's been, this bit is yours.";
  return "Late. Even a few minutes counts as showing up.";
}

export function StudioQuiet(p: StudioLayoutProps) {
  const hour = new Date().getHours();
  const tuner = p.tools.find((t) => t.label === "Tuner");

  return (
    <div className="studio studio-quiet">
      <div className="quiet-stage">
        <p className="quiet-opening">{opening(hour)}</p>

        {p.next ? (
          <>
            <span className="quiet-kicker">Where you left off</span>
            <h1 className="quiet-title">{stepTitle(p.next)}</h1>
            <p className="quiet-sub">{stepSub(p.next)}</p>
            <button className="quiet-begin" onClick={() => p.onStartStep(p.next!)}>
              Begin
            </button>
          </>
        ) : p.steps.length ? (
          <>
            <span className="quiet-kicker">Nothing left to get through</span>
            <h1 className="quiet-title">Play for yourself</h1>
            <p className="quiet-sub">
              You've done what you set out to do. Whatever happens now is just music.
            </p>
            <button className="quiet-begin" onClick={p.onEditSet}>
              Choose something
            </button>
          </>
        ) : (
          <>
            <span className="quiet-kicker">An empty page</span>
            <h1 className="quiet-title">Play whatever you like</h1>
            <p className="quiet-sub">
              There's no routine set, and that's a perfectly good way to practise.
            </p>
            <button className="quiet-begin" onClick={p.onEditSet}>
              Choose something
            </button>
          </>
        )}

        {/* The one piece of craft advice that's true on every instrument, every
            day, and asks nothing of you. */}
        {tuner && (
          <button className="quiet-tune" onClick={() => p.onLaunch(tuner)}>
            Tune first
          </button>
        )}
      </div>

      <div className="quiet-rail">
        {!p.onBreak && (
          <button className="quiet-rail-btn" onClick={p.onBreakStart}>
            <PauseIcon />
            Rest
          </button>
        )}
        <button className="quiet-rail-btn" onClick={p.onLeave}>
          <ArrowLeftIcon />
          Put it down
        </button>
      </div>
    </div>
  );
}
