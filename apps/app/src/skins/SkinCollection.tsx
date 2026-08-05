/**
 * The Collection — full-screen overlay listing every milestone in the active
 * identity's world, earned and locked alike. Locked rungs show their progress
 * fraction (Opal's move: anticipation is rendered, not hidden). Earned rungs
 * glow; the ladder itself is the reward shelf.
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../ui/icons.tsx";
import { tapLight } from "../ui/haptics.ts";
import { skinMeta, type SkinId } from "./index.ts";
import {
  HOUR_MILESTONES,
  STREAK_MILESTONES,
  isEarned,
  milestoneFrac,
  milestoneValue,
  type HeroStats,
  type Milestone,
} from "./milestones.ts";

/** Shared sigil — a faceted pebble the skins recolor; earned ones are lit. */
function Sigil({ earned, tier }: { earned: boolean; tier: number }) {
  return (
    <svg className="sk-sigil" viewBox="0 0 40 40" aria-hidden="true" data-tier={tier}>
      <defs>
        <radialGradient id={`sig-${tier}-${earned ? "on" : "off"}`} cx="38%" cy="30%" r="80%">
          <stop offset="0%" stopColor="var(--sk-sigil-hi)" />
          <stop offset="100%" stopColor="var(--sk-sigil-lo)" />
        </radialGradient>
      </defs>
      <path
        d="M20 3 L33 10 L36 24 L26 36 L12 35 L5 22 L9 9 Z"
        fill={earned ? `url(#sig-${tier}-on)` : "var(--sk-sigil-locked)"}
        stroke={earned ? "var(--sk-sigil-rim)" : "var(--sk-sigil-locked-rim)"}
        strokeWidth="1.2"
      />
      {earned && <path d="M20 3 L26 36 M33 10 L12 35" stroke="var(--sk-sigil-facet)" strokeWidth="0.8" opacity="0.5" />}
    </svg>
  );
}

function Ladder({
  title,
  unit,
  milestones,
  skin,
  stats,
}: {
  title: string;
  unit: string;
  milestones: Milestone[];
  skin: SkinId;
  stats: HeroStats;
}) {
  return (
    <section className="sk-ladder" aria-label={title}>
      <span className="sk-label">{title}</span>
      {milestones.map((m, i) => {
        const earned = isEarned(m, stats);
        const frac = milestoneFrac(m, stats);
        return (
          <div key={m.id} className={["sk-ladder-row", earned ? "is-earned" : ""].join(" ")}>
            <Sigil earned={earned} tier={i} />
            <div className="sk-ladder-text">
              <span className="sk-ladder-name">{m.names[skin]}</span>
              <span className="sk-ladder-sub">
                {earned
                  ? `${m.threshold}${unit}`
                  : `${Math.floor(milestoneValue(m, stats))}/${m.threshold}${unit}`}
              </span>
            </div>
            {!earned && (
              <div className="sk-track" aria-hidden="true">
                <span style={{ width: `${Math.round(frac * 100)}%` }} />
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function SkinCollection({
  skin,
  stats,
  onClose,
}: {
  skin: SkinId;
  stats: HeroStats;
  onClose: () => void;
}) {
  const meta = skinMeta(skin);
  // Esc closes on web/dev; the back button is the touch path.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // A dialog receives focus when it opens and hands it back when it closes —
  // without this, keyboard/VoiceOver users stay on the covered hero button.
  const backRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    return () => prev?.focus();
  }, []);

  // Portalled to <body>: .sk-home isolates its stacking context (for the z:-1
  // atmosphere layer), which would trap this overlay's z-index UNDER the fixed
  // tab bar — leaving the nav tappable on top of an "aria-modal" dialog.
  return createPortal(
    <div className="sk-collection" role="dialog" aria-modal="true" aria-label="Your collection">
      <header className="sk-collection-top">
        <button
          ref={backRef}
          className="sk-iconbtn"
          aria-label="Back"
          onClick={() => {
            tapLight();
            onClose();
          }}
        >
          <ArrowLeftIcon />
        </button>
        <div className="sk-collection-heading">
          <span className="sk-label">{meta.name}</span>
          <h1 className="sk-collection-title">The Collection</h1>
        </div>
      </header>
      <div className="sk-collection-body">
        <Ladder
          title="Hours of practice"
          unit="h"
          milestones={HOUR_MILESTONES}
          skin={skin}
          stats={stats}
        />
        <Ladder
          title="Longest streak"
          unit="d"
          milestones={STREAK_MILESTONES}
          skin={skin}
          stats={stats}
        />
      </div>
    </div>,
    document.body,
  );
}
