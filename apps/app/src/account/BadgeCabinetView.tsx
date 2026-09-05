/**
 * Achievements — the full medal cabinet, as its own pushed screen.
 *
 * It used to fold open inside the Account tab, forty medals long, between the
 * quests and the analytics; the Overview now shows what has changed (just
 * earned, closest) and this screen holds the whole cabinet, tier by tier.
 * All data derives from the persisted gamification store — nothing here
 * talks to the server.
 */
import {
  ACHIEVEMENTS,
  closestAchievement,
  recentlyUnlocked,
  TIER_LABEL,
  TIER_ORDER,
  type Tier,
} from "../state/achievements.ts";
import { levelFromXp } from "../state/quests.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { Badge, GlyphIcon } from "../quests/widgets.tsx";
import { appLocale } from "../i18n.ts";

/** One-line "what this tier is" caption under each group heading. */
const TIER_BLURB: Record<Tier, string> = {
  bronze: "Easy wins to get you going",
  silver: "Intermediate goals",
  gold: "The long-haul mastery badges",
};

export function BadgeCabinetView() {
  const xp = useGamification((s) => s.xp);
  const bestStreak = useGamification((s) => s.bestStreak);
  const unlocked = useGamification((s) => s.unlocked);
  const totals = useGamification((s) => s.totals);
  const practiceMs = useStudioSession((s) => s.totals.lifetimeMs);

  const now = new Date();
  const { level } = levelFromXp(xp);
  const badges = ACHIEVEMENTS.filter((a) => a.id in unlocked).length;
  const ctx = { totals, bestStreak, xp, level, practiceMs };
  const closest = closestAchievement(ctx, unlocked);
  const recent = recentlyUnlocked(unlocked, now);

  return (
    <div className="panel">
      <div className="acct-card-head">
        <strong>
          {badges} of {ACHIEVEMENTS.length} earned
        </strong>
        <span className="streak-chip">{Math.round((badges / ACHIEVEMENTS.length) * 100)}%</span>
      </div>
      <div className="acct-progress" role="progressbar" aria-valuenow={badges} aria-valuemin={0} aria-valuemax={ACHIEVEMENTS.length}>
        <i style={{ width: `${Math.round((badges / ACHIEVEMENTS.length) * 100)}%` }} />
      </div>

      {recent.length > 0 && (
        <div className="badge-recent">
          <span className="badge-recent-head hint">Just earned</span>
          <ul className="badge-recent-list">
            {recent.slice(0, 4).map(({ def, at }) => (
              <li key={def.id} className={`badge-recent-item badge-${def.tier}`}>
                <span className="badge-recent-glyph" aria-hidden="true">
                  <GlyphIcon glyph={def.glyph} />
                </span>
                <span className="badge-recent-title">{def.title}</span>
                <span className="badge-recent-when hint">
                  {new Date(at).toLocaleDateString(appLocale(), { month: "short", day: "numeric" })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {closest && (
        <div className="closest-badge">
          <span className="closest-glyph" aria-hidden="true">
            <GlyphIcon glyph={closest.def.glyph} />
          </span>
          <span className="closest-text">
            <strong>Closest: {closest.def.title}</strong>
            <span className="hint" style={{ margin: 0 }}>
              {closest.current.toLocaleString(appLocale())} / {closest.target.toLocaleString(appLocale())}
              {closest.unit ? ` ${closest.unit}` : ""} — {closest.def.blurb.toLowerCase()}
            </span>
          </span>
        </div>
      )}
      {TIER_ORDER.map((tier) => {
        const defs = ACHIEVEMENTS.filter((a) => a.tier === tier);
        const got = defs.filter((a) => a.id in unlocked).length;
        return (
          <section key={tier} className={`badge-tier badge-tier-${tier}`}>
            <div className="badge-tier-head">
              <span className={`tier-pip tier-${tier}`} aria-hidden="true" />
              <span className="badge-tier-name">{TIER_LABEL[tier]}</span>
              <span className="badge-tier-blurb hint">{TIER_BLURB[tier]}</span>
              <span className="streak-chip">
                {got}/{defs.length}
              </span>
            </div>
            <ul className="badge-grid">
              {defs.map((a) => (
                <Badge key={a.id} def={a} unlockedDate={unlocked[a.id]} progress={a.progress?.(ctx)} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
