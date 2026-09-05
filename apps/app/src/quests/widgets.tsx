/**
 * Gamification widgets — the cute layer. An inky octopus mascot (drawn in the
 * logo's single-stroke style: ink lines, round caps, one mint accent), a
 * streak widget with a 7-day dot row, quest cards with springy progress bars,
 * an XP level ring, scalloped achievement medals, and the celebration toast.
 * All pure presentation; state lives in state/useGamification + useHistory.
 */
import { useEffect, useState } from "react";
import { dayOf, streakDays, type PracticeRun } from "../state/history.ts";
import { QUEST_GLIMMERS, levelFromXp, type Glyph, type QuestProgress } from "../state/quests.ts";
import { TIER_GLIMMERS, type AchievementDef, type AchievementProgress } from "../state/achievements.ts";
import { useGamification } from "../state/useGamification.ts";
import { useHistory } from "../state/useHistory.ts";
import { appLocale } from "../i18n.ts";

/* ----------------------------------------------------------- glyphs ------ */

/** Tiny 20px line glyphs shared by quest cards and badges. */
export function GlyphIcon({ glyph }: { glyph: Glyph }) {
  const base = {
    width: 20,
    height: 20,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  switch (glyph) {
    case "note":
      return (
        <svg {...base}>
          <circle cx="7.2" cy="14.8" r="2.6" fill="currentColor" stroke="none" />
          <path d="M9.8 14.8V4.2" />
          <path d="M9.8 4.2q4.6 1.2 4.2 5.4" />
        </svg>
      );
    case "curl":
      return (
        <svg {...base}>
          <path d="M16.5 10a6.5 6.5 0 1 1-13 0 4.9 4.9 0 0 1 9.8 0 3.3 3.3 0 0 1-6.6 0" />
          <circle cx="9.4" cy="10" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "star":
      return (
        <svg {...base}>
          <path d="M10 2.6l2.2 4.5 5 .7-3.6 3.5.9 4.9L10 13.9l-4.5 2.3.9-4.9L2.8 7.8l5-.7z" />
        </svg>
      );
    case "target":
      return (
        <svg {...base}>
          <circle cx="10" cy="10" r="6.8" />
          <circle cx="10" cy="10" r="3.2" />
          <circle cx="10" cy="10" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "stack":
      return (
        <svg {...base}>
          <path d="M5 16.5v-6" />
          <path d="M10 16.5v-10" />
          <path d="M15 16.5v-7.5" />
        </svg>
      );
    case "bow":
      return (
        <svg {...base}>
          <path d="M4.5 15.5L15.5 4.5" />
          <path d="M3.5 12.5l4 4" />
        </svg>
      );
    case "books":
      return (
        <svg {...base}>
          <path d="M4.5 3.5h4v13h-4z" />
          <path d="M11.5 3.5h4v13h-4z" />
        </svg>
      );
    case "moon":
      return (
        <svg {...base}>
          <path d="M13.5 3.2a7.4 7.4 0 1 0 3.3 13 6 6 0 0 1-3.3-13z" />
        </svg>
      );
    case "sun":
      return (
        <svg {...base}>
          <circle cx="10" cy="10" r="3.6" />
          <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4" />
        </svg>
      );
    case "heart":
      return (
        <svg {...base}>
          <path d="M10 16.4C5.4 12.8 3.2 10 4.6 7.2c1.2-2.3 4.2-2.2 5.4.3 1.2-2.5 4.2-2.6 5.4-.3 1.4 2.8-.8 5.6-5.4 9.2z" />
        </svg>
      );
    case "medal":
      return (
        <svg {...base}>
          <circle cx="10" cy="8" r="4.6" />
          <path d="M7.5 11.8L6 17l4-2 4 2-1.5-5.2" />
        </svg>
      );
    case "flame":
      return (
        <svg {...base}>
          <path d="M10.5 2.5c2.8 2.9 4.3 5.3 4.3 7.9a4.8 4.8 0 0 1-9.6 0c0-1.4.5-2.6 1.6-3.6.1 1.5 1 2.3 2.1 2.5-1.4-2.8-.9-5.1 1.6-6.8z" />
        </svg>
      );
    case "bolt":
      return (
        <svg {...base}>
          <path d="M11 2.5 4.8 11h4l-1 6.5L15.2 9h-4z" />
        </svg>
      );
    case "crown":
      return (
        <svg {...base}>
          <path d="M3.5 6.5l3 3.2 3.5-5 3.5 5 3-3.2-1.3 9.3H4.8z" />
          <path d="M4.8 15.8h10.4" />
        </svg>
      );
    case "clock":
      return (
        <svg {...base}>
          <circle cx="10" cy="10" r="7.2" />
          <path d="M10 5.8V10l3 1.8" />
        </svg>
      );
    case "hourglass":
      return (
        <svg {...base}>
          <path d="M5.5 2.8h9M5.5 17.2h9" />
          <path d="M6.5 2.8v3.1L10 10l3.5-4.1V2.8" />
          <path d="M6.5 17.2v-3.1L10 10l3.5 4.1v3.1" />
        </svg>
      );
  }
}

/* ----------------------------------------------------------- mascot ------ */

/** Streak-milestone tier: how many of the badge thresholds (3/7/14/30/100
 * days — same ladder as the consistency achievements) the streak has passed.
 * 0 for a fresh streak, 5 at a hundred days. Tier ≥ 3 (two weeks) is where
 * the home hero gives Inky fire eyes. */
export function streakTier(days: number): number {
  const thresholds = [3, 7, 14, 30, 100];
  let tier = 0;
  for (const t of thresholds) if (days >= t) tier++;
  return tier;
}

// Cold → hot: grey ash, then amber → orange → deep orange → red → ember as the
// streak climbs (indexed by streakTier, 0–5).
const STREAK_COLORS = ["#9c8b6e", "#e0a52e", "#e07b2e", "#dd5a28", "#d6324c", "#c11f38"];
export function streakColor(days: number): string {
  return STREAK_COLORS[streakTier(days)];
}

/**
 * Inky the octopus — head in solid ink, curling tentacles in the logo's
 * stroke style, mint cheeks. Happy (practiced today) gets a smile and a bob.
 *
 * `interactive` makes Inky tappable: a poke triggers a one-shot squish-and-
 * wobble (the `mascot-poke` class, cleared on animationend so it can replay on
 * the next tap). Under Reduce Motion the accessibility block in styles.css
 * stills Inky outright (`animation: none`, poke included) — the blanket 1ms rule
 * alone would re-loop his idle float a thousand times a second.
 *
 * `fireEyes` (a long streak — see `streakTier`) swaps the pupils for little
 * flames. Fire keeps its own warm hues rather than theme tokens; it should
 * read as fire on any skin.
 */
export function Mascot({
  happy,
  size = 84,
  interactive = false,
  fireEyes = false,
}: {
  happy: boolean;
  size?: number;
  interactive?: boolean;
  fireEyes?: boolean;
}) {
  const [poked, setPoked] = useState(false);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={["mascot", happy ? "mascot-happy" : "", interactive ? "mascot-tappable" : "", poked ? "mascot-poke" : ""].join(" ")}
      aria-hidden={interactive ? undefined : "true"}
      role={interactive ? "button" : undefined}
      aria-label={interactive ? "Poke Inky the octopus" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onPointerDown={interactive ? () => setPoked(true) : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setPoked(true);
              }
            }
          : undefined
      }
      onAnimationEnd={
        poked
          ? (e) => {
              if (e.animationName === "mascot-poke") setPoked(false);
            }
          : undefined
      }
    >
      {/* head */}
      <path
        d="M16 28a16 16 0 0 1 32 0v5q0 4-4 4H20q-4 0-4-4z"
        fill="currentColor"
        stroke="none"
      />
      {/* tentacles — four curls (sway like they're treading water) */}
      <g className="mascot-tentacles" stroke="currentColor" strokeWidth="4.4" strokeLinecap="round">
        <path d="M21 38q-1 7-5 9-3 1.6-5.5-.8" />
        <path d="M29 38.5q-.5 8-3.5 11-2.4 2.4-5.2 1" />
        <path d="M35 38.5q.5 8 3.5 11 2.4 2.4 5.2 1" />
        <path d="M43 38q1 7 5 9 3 1.6 5.5-.8" />
      </g>
      {/* eyes — whites blink shut now and then; pupils dart around */}
      <g className="mascot-eyes">
        <circle cx="25.5" cy="24.5" r="3.7" fill="var(--md-surface)" />
        <circle cx="38.5" cy="24.5" r="3.7" fill="var(--md-surface)" />
        {fireEyes ? (
          <g className="mascot-flames">
            {[25.5, 38.5].map((cx) => (
              <g key={cx} transform={`translate(${cx} 24.9)`}>
                <path
                  d="M0 2.3C-1.7 2.3-2.5 1-2-.3-1.7-1.1-1-1.6-.4-2.9 0-1.9.9-1.5 1.5-.7 2.3.3 2 1.6 1 2.1.7 2.25.4 2.3 0 2.3Z"
                  fill="#f97316"
                />
                <path
                  d="M0 2.3C-.9 2.3-1.3 1.6-1.1.9-.9.3-.4 0-.1-.7.2-.1.7.3.9.9 1.1 1.6.7 2.3 0 2.3Z"
                  fill="#fbbf24"
                />
              </g>
            ))}
          </g>
        ) : (
          <g className="mascot-pupils">
            <circle cx="26.2" cy="25" r="1.7" fill="currentColor" />
            <circle cx="39.2" cy="25" r="1.7" fill="currentColor" />
          </g>
        )}
      </g>
      {/* mint cheeks */}
      <circle cx="21" cy="29.5" r="2.1" fill="var(--accent)" />
      <circle cx="43" cy="29.5" r="2.1" fill="var(--accent)" />
      {/* mouth */}
      {happy ? (
        <path
          className="mascot-mouth"
          d="M28.5 30q3.5 3.4 7 0"
          stroke="var(--md-surface)"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      ) : (
        <circle className="mascot-mouth" cx="32" cy="30.5" r="1.5" stroke="var(--md-surface)" strokeWidth="1.8" />
      )}
    </svg>
  );
}

/* ------------------------------------------------------- week dots ------- */

/** The last 7 local days (oldest → today) with practiced/frozen/today flags. */
export function weekDots(
  runs: PracticeRun[],
  now: Date = new Date(),
  frozen: ReadonlySet<string> = new Set(),
): { label: string; practiced: boolean; frozen: boolean; isToday: boolean }[] {
  const days = new Set(runs.map((r) => dayOf(r.date)));
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = dayOf(d.toISOString());
    out.push({
      label: d.toLocaleDateString(appLocale(), { weekday: "narrow" }),
      practiced: days.has(key),
      frozen: !days.has(key) && frozen.has(key),
      isToday: i === 0,
    });
  }
  return out;
}

export function WeekDots({
  runs,
  compact,
  frozen,
}: {
  runs: PracticeRun[];
  compact?: boolean;
  frozen?: ReadonlySet<string>;
}) {
  return (
    <div className={["week-dots", compact ? "week-dots-sm" : ""].join(" ")} aria-label="Last 7 days">
      {weekDots(runs, new Date(), frozen).map((d, i) => (
        <span
          key={i}
          className={[
            "week-dot",
            d.practiced ? "dot-on" : "",
            d.frozen ? "dot-frozen" : "",
            d.isToday ? "dot-today" : "",
          ].join(" ")}
          title={d.frozen ? "Streak frozen — we saved this day" : undefined}
        >
          <i />
          {!compact && <em>{d.label}</em>}
        </span>
      ))}
    </div>
  );
}

/* ----------------------------------------------------- streak flame ------ */

// A flame body path (viewBox 0 0 32 32) reused for the glow + solid body.
const FLAME_BODY =
  "M16 3 C 19 10 25 13 22.5 21 A 6.5 6.5 0 0 1 9.5 21 C 8.5 16 12.5 14 12.5 9.5 C 12.5 14 15 15 16 13.5 C 16.6 9.5 16 6 16 3 Z";

/** A horizontal swipe anywhere puffs a gust of wind (transient direction). */
function useWindGust(): 0 | 1 | -1 {
  const [gust, setGust] = useState<0 | 1 | -1>(0);
  useEffect(() => {
    let x0 = 0,
      y0 = 0,
      t0 = 0,
      tracking = false;
    const down = (e: PointerEvent) => {
      x0 = e.clientX;
      y0 = e.clientY;
      t0 = Date.now();
      tracking = true;
    };
    const up = (e: PointerEvent) => {
      if (!tracking) return;
      tracking = false;
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      if (Date.now() - t0 < 700 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        setGust(dx > 0 ? 1 : -1);
        window.setTimeout(() => setGust(0), 1150);
      }
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
    };
  }, []);
  return gust;
}

/** A flame that grows and heats up with the streak; ashes at zero. A swipe blows
 *  a gust of wind that bends it over (or scatters the ashes) then it recovers. */
export function StreakFlame({ streak, size }: { streak: number; size?: number }) {
  const tier = streakTier(streak);
  const px = size ?? 26 + tier * 6;
  const gust = useWindGust();
  const gustClass = gust === 1 ? "gust gust-right" : gust === -1 ? "gust gust-left" : "";

  if (tier === 0) {
    return (
      <span className={`streak-flame streak-ashes ${gustClass}`.trim()} aria-hidden="true">
        <svg width={px} height={px} viewBox="0 0 32 32">
          <path className="ash-mound" d="M7 25 Q16 20 25 25 Q25 28.5 16 28.5 Q7 28.5 7 25 Z" fill="#9c8b6e" opacity="0.55" />
          <circle className="ash-ember spark1" cx="12" cy="25" r="1.1" fill="#c2532e" opacity="0.5" />
          <circle className="ash-ember spark2" cx="19.5" cy="25.6" r="0.9" fill="#c2532e" opacity="0.4" />
        </svg>
      </span>
    );
  }
  return (
    <span className={`streak-flame ${gustClass}`.trim()} style={{ color: STREAK_COLORS[tier] }} aria-hidden="true">
      <svg width={px} height={px} viewBox="0 0 32 32">
        <path className="flame-glow" d={FLAME_BODY} fill="currentColor" />
        <path className="flame-body" d={FLAME_BODY} fill="currentColor" />
        <path
          className="flame-core"
          d="M16 14 C 17.5 17 20 18.5 18.3 22.5 A 3.2 3.2 0 0 1 13.7 22.5 C 12.4 19.2 14.8 17.4 16 14 Z"
          fill="#ffd27a"
        />
        <circle className="flame-spark spark1" cx="16.5" cy="9" r="0.9" fill="#ffdd8a" />
        <circle className="flame-spark spark2" cx="19" cy="13" r="0.7" fill="#ffcf6b" />
      </svg>
    </span>
  );
}

/* --------------------------------------------------------- streak -------- */

/** The hero streak widget: mascot + day count + week dots + nudge. */
export function StreakWidget() {
  const runs = useHistory((s) => s.runs);
  const bestStreak = useGamification((s) => s.bestStreak);
  const freezes = useGamification((s) => s.freezes);
  const frozenDays = useGamification((s) => s.frozenDays);
  const frozen = new Set(frozenDays);
  const streak = streakDays(runs, new Date(), frozen);
  const today = dayOf(new Date().toISOString());
  const practicedToday = runs.some((r) => dayOf(r.date) === today);

  return (
    <div className="streak-widget">
      <Mascot happy={practicedToday} interactive />
      <div className="streak-figures">
        <span className="streak-count">
          {streak}
          <em>day{streak === 1 ? "" : "s"}</em>
        </span>
        <WeekDots runs={runs} frozen={frozen} />
        <span className="hint" style={{ margin: 0 }}>
          {practicedToday
            ? streak >= 2
              ? "Streak safe — beautifully done."
              : "Today is day one. Come back tomorrow!"
            : streak > 0
              ? "Practice today to keep your streak."
              : "Play anything today to start a streak."}
          {bestStreak > 1 ? ` Best: ${bestStreak}.` : ""}
        </span>
        {freezes > 0 && (
          <span className="streak-chip" title="Auto-spent to protect your streak on a missed day">
            ❄ {freezes} freeze{freezes === 1 ? "" : "s"} banked
          </span>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------- level ring ------ */

export function LevelRing({ xp, size = 76 }: { xp: number; size?: number }) {
  const { level, into, toNext } = levelFromXp(xp);
  const r = 30;
  const c = 2 * Math.PI * r;
  // Guard a non-finite ratio (e.g. xp loaded as NaN, or toNext 0): a NaN here
  // becomes a NaN SVG stroke-dasharray below, which WebKit forwards to
  // CoreGraphics ("invalid numeric value (NaN) ... is being ignored"). Clamp
  // to a finite [0,1] -- identical for every valid xp, just never NaN.
  const ratio = into / toNext;
  const frac = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return (
    <div className="level-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox="0 0 76 76" aria-hidden="true">
        <circle cx="38" cy="38" r={r} fill="none" stroke="var(--md-outline-variant)" strokeWidth="6" />
        <circle
          cx="38"
          cy="38"
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${c * frac} ${c}`}
          transform="rotate(-90 38 38)"
          className="level-arc"
        />
      </svg>
      <span className="level-num">
        <em>LV</em>
        {level}
      </span>
    </div>
  );
}

/* ------------------------------------------------------- quest card ------ */

export function QuestCard({ q }: { q: QuestProgress }) {
  const pct = Math.round((q.progress / q.def.target) * 100);
  return (
    <li className={["quest-card", q.done ? "quest-done" : ""].join(" ")}>
      <span className="quest-glyph" aria-hidden="true">
        {q.done ? (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="quest-check">
            <path d="M4 10.5l4 4 8-9" />
          </svg>
        ) : (
          <GlyphIcon glyph={q.def.glyph} />
        )}
      </span>
      <span className="quest-text">
        <span className="quest-title">{q.def.title}</span>
        <span className="quest-blurb">{q.def.blurb}</span>
        <span className="quest-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${pct}%` }} />
        </span>
      </span>
      <span className="quest-meta mono">
        {q.progress}/{q.def.target}
        <em>
          +{q.def.xp} XP · ✦{QUEST_GLIMMERS}
        </em>
      </span>
    </li>
  );
}

/* ----------------------------------------------------------- badge ------- */

export function Badge({
  def,
  unlockedDate,
  progress,
}: {
  def: AchievementDef;
  unlockedDate?: string;
  /** Countable progress for the locked-badge hint (omitted → no bar). */
  progress?: AchievementProgress;
}) {
  const unit = progress?.unit ? ` ${progress.unit}` : "";
  const unlocked = !!unlockedDate;
  // Only show a bar with real headway to make: not unlocked, not empty.
  const bar =
    !unlocked && progress && progress.current > 0 && progress.current < progress.target
      ? progress
      : null;
  const pct = bar ? Math.round((bar.current / bar.target) * 100) : 0;
  return (
    <li className={["badge", `badge-${def.tier}`, unlocked ? "badge-on" : "badge-off"].join(" ")}>
      <span className="badge-medal" aria-hidden="true">
        <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
          <circle cx="32" cy="32" r="29" stroke="currentColor" strokeWidth="2.4" strokeDasharray="3.8 4.3" strokeLinecap="round" />
          <circle cx="32" cy="32" r="23" className="badge-core" />
        </svg>
        <span className="badge-glyph">
          <GlyphIcon glyph={def.glyph} />
        </span>
      </span>
      <span className="badge-title">{def.title}</span>
      {/* Locked badges carry their price in glimmers; an earned one carries
          the day it was earned instead — the reward is already in the purse,
          and a figure there would read as something still to collect. */}
      <span className="badge-blurb">
        {unlocked
          ? new Date(unlockedDate).toLocaleDateString(appLocale(), { month: "short", day: "numeric" })
          : `${def.blurb} · ✦${TIER_GLIMMERS[def.tier]}`}
      </span>
      {bar && (
        <span
          className="badge-bar"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          title={`${bar.current.toLocaleString(appLocale())} / ${bar.target.toLocaleString(appLocale())}${unit}`}
        >
          <i style={{ width: `${pct}%` }} />
          <em className="mono">
            {bar.current.toLocaleString(appLocale())} / {bar.target.toLocaleString(appLocale())}
            {unit}
          </em>
        </span>
      )}
    </li>
  );
}

/* ------------------------------------------------- celebration toast ----- */

const TOAST_MS = 3400;

/** Mount once (main.tsx) — shows queued celebrations one at a time. */
export function QuestToaster() {
  const head = useGamification((s) => s.celebrations[0]);
  const queue = useGamification((s) => s.celebrations.length);
  const dismiss = useGamification((s) => s.dismissCelebration);

  useEffect(() => {
    if (!head) return;
    const t = window.setTimeout(dismiss, TOAST_MS);
    return () => window.clearTimeout(t);
  }, [head, dismiss]);

  if (!head) return null;
  return (
    <button className="celebrate" key={`${queue}:${head.detail}`} onClick={dismiss} aria-live="polite">
      <span className="confetti" aria-hidden="true">
        {Array.from({ length: 7 }, (_, i) => (
          <i key={i} style={{ "--ci": i } as React.CSSProperties} />
        ))}
      </span>
      <span
        className={["celebrate-glyph", head.tier ? `celebrate-${head.tier}` : ""].join(" ")}
        aria-hidden="true"
      >
        {head.kind === "streak" ? (
          <Mascot happy size={40} />
        ) : (
          <GlyphIcon
            glyph={head.glyph ?? (head.kind === "badge" || head.kind === "level" ? "medal" : "star")}
          />
        )}
      </span>
      <span className="celebrate-text">
        <strong>{head.title}</strong>
        <span>
          {head.detail}
          {head.xp ? ` · +${head.xp} XP` : ""}
        </span>
      </span>
    </button>
  );
}
