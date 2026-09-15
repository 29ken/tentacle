/**
 * The present on the session summary — what today's practice just earned,
 * wrapped, and opened by the player's own tap.
 *
 * The glimmers are ALREADY THEIRS by the time this renders (the balance is
 * derived from studio minutes, never banked — see sessionGlimmers). Nothing
 * here credits anything, so the tap is pure ceremony: it exists because a
 * number that simply appears in a stat tile is a receipt, while a box you open
 * yourself is a reward. That is also why nothing is lost by ignoring it — walk
 * out without tapping and the purse is exactly as full.
 *
 * Shown only where the currency is real (StudioSummary gates it): The Deep,
 * signed in, with an Inky to spend on. A "+25 glimmers" on a skin with no purse
 * and no shop would be a reward for nothing the player can see.
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { notifySuccess, tapLight } from "../ui/haptics.ts";
import { useTf } from "../i18n.ts";

/** How long the lid takes to clear the box, i.e. when the prize is legible. */
const LID_MS = 260;
/** How long the count-up runs once the box is open. */
const COUNT_MS = 780;

/** Fixed spark angles — a scatter, but the same scatter every time: a reward
 *  that looks different on each open reads as a slot machine, not a gift. */
const SPARKS = [-78, -50, -22, 6, 30, 58, 96, 128, 156, -140, -112, 174];

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** closed → the box sits and invites; opening → the lid is in the air;
 *  open → the number is counting up. The last two look identical to CSS
 *  (`.is-open` covers both) on purpose: re-selecting a running animation
 *  mid-flight would restart it and snap the lid back onto the box. */
type Phase = "closed" | "opening" | "open";

export function GlimmerPresent({ amount }: { amount: number }) {
  const tf = useTf();
  const [phase, setPhase] = useState<Phase>("closed");
  const [shown, setShown] = useState(0);

  const open = useCallback(() => {
    setPhase((p) => (p === "closed" ? "opening" : p));
    tapLight();
  }, []);

  // Hold "opening" only as long as the lid needs; the count starts when there
  // is something to read.
  useEffect(() => {
    if (phase !== "opening") return;
    if (prefersReducedMotion()) {
      setPhase("open");
      return;
    }
    const id = window.setTimeout(() => setPhase("open"), LID_MS);
    return () => window.clearTimeout(id);
  }, [phase]);

  // The count-up. Eased out, so it sprints and then settles on the figure
  // rather than crawling the last few.
  useEffect(() => {
    if (phase !== "open") return;
    notifySuccess();
    if (prefersReducedMotion() || amount <= 1) {
      setShown(amount);
      return;
    }
    let raf = 0;
    let start = 0;
    const step = (t: number) => {
      if (!start) start = t;
      const p = Math.min(1, (t - start) / COUNT_MS);
      setShown(Math.round(amount * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phase, amount]);

  const opened = phase !== "closed";
  // Everything the words say lands on ONE beat, when the counter stops: the
  // figure, the caption and the colour together. Flipping any of them during
  // the flight gives the number away early and makes the count-up decorative.
  const landed = opened && shown >= amount;

  return (
    <div
      className={`glim-present ${opened ? "is-open" : "is-closed"}${landed ? " is-landed" : ""}`}
    >
      <button
        type="button"
        className="glim-box"
        onClick={open}
        disabled={opened}
        /* No amount in the label: the button's job is to say what tapping does,
           and the figure is announced by the caption's live region once it is
           actually revealed — the same order a sighted player gets it in. */
        aria-label="Open your practice present"
      >
        <span className="glim-burst" aria-hidden="true" />
        <span className="glim-sparks" aria-hidden="true">
          {SPARKS.map((a, i) => (
            <i key={a} style={{ "--a": `${a}deg`, "--i": i } as CSSProperties} />
          ))}
        </span>
        <span className="glim-prize" aria-hidden="true">
          <span className="glim-mark">✦</span>
          <span className="glim-count">{shown}</span>
        </span>
        <span className="glim-base" aria-hidden="true">
          <span className="glim-band" />
        </span>
        <span className="glim-lid" aria-hidden="true">
          <span className="glim-band" />
          <span className="glim-bow">
            <i />
            <i />
          </span>
        </span>
      </button>
      {/* The caption waits for the counter to land. Announcing the total while
          the numerals are still spinning past it gives the answer away and
          makes the count look like decoration; landing together is the beat
          the whole thing is built around. It also means the live region fires
          once, with the final figure, rather than mid-count. */}
      <p className="glim-caption" role="status">
        {/* Through tf(): a count assembled in a template is one text node no
            dictionary key equals, so the caption read English in every locale. */}
        {!landed
          ? "A present for today's practice"
          : amount === 1
            ? "1 glimmer earned"
            : tf("{n} glimmers earned", { n: amount })}
      </p>
      <p className="hint glim-hint">
        {landed ? "Spend them on Inky, back home." : "Tap to open it."}
      </p>
    </div>
  );
}
