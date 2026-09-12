/**
 * Account → Overview → Achievements: the cabinet's front, before you open it.
 *
 * A shelf rather than a list. The card used to be three text rows with grey
 * glyph circles and one "closest" bar — nothing on it looked like a medal, so
 * nothing on it looked worth tapping. Now it shows what the cabinet holds: the
 * latest medals in their own metal (the same art the cabinet draws), the badge
 * you are nearest to as a dimmed medal with a progress ring around it, and a
 * tally per tier. The whole card opens the cabinet.
 *
 * "Latest" is all-time, not the last seven days: a player who earned nothing
 * this week still has medals to show. The seven-day window only decides which
 * of them wear a NEW mark.
 */
import {
  ACHIEVEMENTS,
  closestAchievement,
  RECENT_MS,
  TIER_LABEL,
  TIER_ORDER,
  type AchievementDef,
  type Tier,
} from "../state/achievements.ts";
import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { GlyphIcon } from "../quests/widgets.tsx";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { appLocale } from "../i18n.ts";
import { useTf } from "../i18n.ts";

/** How many earned medals the shelf shows before the "next up" slot. */
const SHELF = 3;

export function AchievementsCard({ onOpen }: { onOpen: () => void }) {
  const tf = useTf();
  const xp = useGamification((s) => s.xp);
  const bestStreak = useGamification((s) => s.bestStreak);
  const unlocked = useGamification((s) => s.unlocked);
  const totals = useGamification((s) => s.totals);
  const practiceMs = useStudioSession((s) => s.totals.lifetimeMs);

  const now = Date.now();
  const { level } = levelFromXp(xp);
  const ctx = { totals, bestStreak, xp, level, practiceMs };
  const closest = closestAchievement(ctx, unlocked);

  // Newest first, unknown ids (a badge retired in a later build) skipped.
  const latest = Object.entries(unlocked)
    .map(([id, at]) => ({ def: ACHIEVEMENTS.find((a) => a.id === id), at: Date.parse(at) }))
    .filter((x): x is { def: AchievementDef; at: number } => x.def != null && !Number.isNaN(x.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, SHELF);
  const earned = ACHIEVEMENTS.filter((a) => a.id in unlocked).length;
  const byTier = (tier: Tier) => {
    const defs = ACHIEVEMENTS.filter((a) => a.tier === tier);
    return { got: defs.filter((a) => a.id in unlocked).length, of: defs.length };
  };

  return (
    <button className="panel acct-ach" onClick={onOpen} aria-label={tf("Achievements: {earned} of {total} earned. Open the cabinet", { earned, total: ACHIEVEMENTS.length })}>
      <span className="acct-card-head" style={{ marginBottom: 0 }}>
        <strong>Achievements</strong>
        <span className="row" style={{ gap: 8, flex: "none" }}>
          <span className="streak-chip">
            {earned} of {ACHIEVEMENTS.length}
          </span>
          <span aria-hidden="true" style={{ display: "inline-flex", color: "var(--md-on-surface-variant)" }}>
            <ChevronRightIcon />
          </span>
        </span>
      </span>
      <span className="acct-progress" role="progressbar" aria-valuenow={earned} aria-valuemin={0} aria-valuemax={ACHIEVEMENTS.length}>
        <i style={{ width: `${Math.round((earned / ACHIEVEMENTS.length) * 100)}%` }} />
      </span>

      <span className="acct-ach-shelf">
        {latest.map(({ def, at }) => (
          <Medal
            key={def.id}
            def={def}
            earned
            sub={
              now - at <= RECENT_MS
                ? "new"
                : new Date(at).toLocaleDateString(appLocale(), { month: "short", day: "numeric" })
            }
            fresh={now - at <= RECENT_MS}
          />
        ))}
        {closest && (
          <Medal
            def={closest.def}
            frac={closest.target > 0 ? closest.current / closest.target : 0}
            sub={`${closest.current.toLocaleString(appLocale())} / ${closest.target.toLocaleString(appLocale())}${closest.unit ? ` ${closest.unit}` : ""}`}
            caption="Next up"
          />
        )}
        {latest.length === 0 && !closest && (
          <span className="hint" style={{ margin: 0, alignSelf: "center" }}>
            Play a take to start on your first badge.
          </span>
        )}
      </span>

      <span className="acct-ach-tiers">
        {TIER_ORDER.map((tier) => {
          const { got, of } = byTier(tier);
          return (
            <span key={tier} className="acct-ach-tier">
              <span className={`tier-pip tier-${tier}`} aria-hidden="true" />
              {TIER_LABEL[tier]} <strong className="mono">{got}/{of}</strong>
            </span>
          );
        })}
      </span>
    </button>
  );
}

/**
 * One medal on the shelf — the cabinet's medal markup (scalloped ring, core,
 * engraved glyph) so the tier CSS paints the same metal here. A locked one is
 * drawn dim with a progress ring around it: how far along the next badge is,
 * in the arc itself rather than in a sentence.
 */
function Medal({
  def,
  earned = false,
  frac,
  sub,
  caption,
  fresh = false,
}: {
  def: AchievementDef;
  earned?: boolean;
  /** 0–1 progress toward a locked badge; draws the ring. */
  frac?: number;
  sub: string;
  /** A small label above the title ("Next up"). */
  caption?: string;
  fresh?: boolean;
}) {
  // The progress ring takes the scalloped ring's place (same radius) rather
  // than sitting on top of it — two rings a pixel apart read as a smudge.
  const r = 29;
  const c = 2 * Math.PI * r;
  const f = frac == null ? 0 : Math.max(0, Math.min(1, frac));
  return (
    <span className={["acct-medal", "badge", `badge-${def.tier}`, earned ? "badge-on" : ""].join(" ")}>
      <span className="acct-medal-disc">
        <span className={["badge-medal", earned ? "" : "badge-off"].join(" ")} aria-hidden="true">
          <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
            {frac == null && (
              <circle cx="32" cy="32" r={r} stroke="currentColor" strokeWidth="2.4" strokeDasharray="3.8 4.3" strokeLinecap="round" />
            )}
            <circle cx="32" cy="32" r="23" className="badge-core" />
          </svg>
          <span className="badge-glyph">
            <GlyphIcon glyph={def.glyph} />
          </span>
        </span>
        {frac != null && (
          <svg className="acct-medal-ring" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
            <circle cx="32" cy="32" r={r} fill="none" stroke="var(--md-outline-variant)" strokeWidth="3" />
            <circle
              cx="32"
              cy="32"
              r={r}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={`${c * f} ${c}`}
              transform="rotate(-90 32 32)"
            />
          </svg>
        )}
      </span>
      {caption && <span className="acct-medal-caption">{caption}</span>}
      <span className="acct-medal-title">{def.title}</span>
      <span className={["acct-medal-sub", fresh ? "acct-medal-new" : ""].join(" ")}>{sub}</span>
    </span>
  );
}
