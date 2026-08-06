/**
 * The Den ("the Ledge") — The Deep's collection, as a place instead of a list.
 * Heavy accreted treasures (hours) REST on the basalt shelf in a tier arc;
 * light-line pieces (streak) FLOAT above on kelp tethers. Locked rungs sit in
 * place as crusted concretions whose glow seams lengthen with progress —
 * anticipation rendered in the crust. Inky idles beside whichever shell you're
 * closest to opening; that is the only nudge this system gives.
 *
 * Also the ceremony gate: the one-time vignettes (hatch / first encounter)
 * play here, and pending retrievals surface as a glowing shell at the den
 * mouth — mined, not shown.
 *
 * Portalled to <body> (same stacking lesson as SkinCollection).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { tapLight } from "../../ui/haptics.ts";
import {
  HOUR_MILESTONES,
  STREAK_MILESTONES,
  isEarned,
  milestoneFrac,
  milestoneValue,
  type HeroStats,
  type Milestone,
} from "../milestones.ts";
import { pendingCeremonies, useDeepState } from "./deepState.ts";
import { inkyStage } from "./inkyStages.ts";
import { Ceremony, EncounterVignette, HatchVignette } from "./Ceremony.tsx";
import { InkyBody } from "./InkyHero.tsx";
import { Concretion, TreasureArt, TreasureDefs } from "./treasures.tsx";

const SCENE_W = 760;

/** Resting slots for the accretion line — a shallow arc along the shelf. */
function shelfSlot(i: number): { x: number; y: number } {
  const x = 70 + i * 78;
  const y = 208 - Math.sin((i / 8) * Math.PI) * 14;
  return { x, y };
}

/** Floating slots for the light line — staggered heights, tethered. */
function floatSlot(i: number): { x: number; y: number } {
  const x = 104 + i * 96;
  const y = 74 + (i % 3) * 26;
  return { x, y };
}

export function Den({
  stats,
  onClose,
}: {
  stats: HeroStats;
  onClose: () => void;
}) {
  const deep = useDeepState();
  const [vignette, setVignette] = useState<"hatch" | "encounter" | null>(null);
  const [queue, setQueue] = useState<Milestone[] | null>(null); // active ceremony run
  const [lifted, setLifted] = useState<Milestone | null>(null); // earned treasure inspection
  const [peek, setPeek] = useState<string | null>(null); // locked shell fraction chip
  const scroller = useRef<HTMLDivElement | null>(null);
  // The rarest rung of a run gets the full approach; the rest play abbreviated.
  const fullCeremonyId = useRef<string | null>(null);

  // Open on the den mouth (the scene is wider than a phone).
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, (SCENE_W - el.clientWidth) / 2);
  }, []);

  // Adoption is idempotent; the vignettes each play at most once, here.
  useEffect(() => {
    deep.ensureAdopted(stats);
    const s = useDeepState.getState();
    if (!s.encounterSeen && s.adopted != null) setVignette("encounter");
    else if (!s.hatchSeen && inkyStage(stats) !== "egg") setVignette("hatch");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);

  // Esc closes; focus lands on Back (same dialog manners as SkinCollection).
  // Two separate mount-once effects: onClose is an inline arrow whose identity
  // changes every parent render (and the parent re-renders once a second during
  // a live studio session), so an effect keyed on it would re-steal focus —
  // including from a live ceremony overlay.
  const backRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    return () => prev?.focus();
  }, []);

  const pending = pendingCeremonies(stats, deep.collected);

  // Inky idles beside the closest-to-open locked shell (or by the den mouth).
  const nearest = useMemo(() => {
    const locked = [...HOUR_MILESTONES, ...STREAK_MILESTONES].filter((m) => !isEarned(m, stats));
    if (locked.length === 0) return null;
    return locked.reduce((a, b) => (milestoneFrac(b, stats) > milestoneFrac(a, stats) ? b : a));
  }, [stats]);
  const inkyAt = useMemo(() => {
    if (!nearest) return { x: SCENE_W / 2 + 70, y: 196 };
    if (nearest.axis === "hours") {
      const i = HOUR_MILESTONES.findIndex((m) => m.id === nearest.id);
      const s = shelfSlot(i);
      return { x: Math.min(s.x + 52, SCENE_W - 40), y: s.y - 6 };
    }
    const i = STREAK_MILESTONES.findIndex((m) => m.id === nearest.id);
    const s = floatSlot(i);
    return { x: Math.min(s.x + 44, SCENE_W - 40), y: 186 };
  }, [nearest]);

  const startRetrievals = () => {
    tapLight();
    fullCeremonyId.current = pending[0]?.id ?? null;
    setQueue(pending);
  };

  const finishOne = () => {
    if (!queue || queue.length === 0) return setQueue(null);
    const [done, ...rest] = queue;
    deep.markCollected(done.id);
    setQueue(rest.length > 0 ? rest : null);
  };

  const slotFor = (m: Milestone, i: number) => (m.axis === "hours" ? shelfSlot(i) : floatSlot(i));

  const renderSlot = (m: Milestone, i: number) => {
    const earned = isEarned(m, stats) && deep.collected.includes(m.id);
    const awaiting = isEarned(m, stats) && !deep.collected.includes(m.id);
    const { x, y } = slotFor(m, i);
    const frac = milestoneFrac(m, stats);
    return (
      <g key={m.id} transform={`translate(${x} ${y})`}>
        {m.axis === "streak" && (
          <line x1="0" y1="14" x2={i % 2 ? -6 : 6} y2={206 - y} stroke="var(--sk-tether)" strokeWidth="1" opacity="0.5" />
        )}
        {earned ? (
          <g
            className="den-slot den-earned"
            role="button"
            tabIndex={0}
            aria-label={`${m.names.deep} — earned`}
            onClick={() => {
              tapLight();
              setLifted(m);
            }}
            onKeyDown={(e) => e.key === "Enter" && setLifted(m)}
          >
            <TreasureArt id={m.id} />
          </g>
        ) : awaiting ? (
          // earned but not yet retrieved — it waits at the den mouth, so here
          // the slot shows only a faint reserved shadow
          <circle r="8" fill="none" stroke="var(--sk-tether)" strokeDasharray="2 4" opacity="0.5" />
        ) : (
          <g
            className="den-slot den-locked"
            role="button"
            tabIndex={0}
            aria-label={`${m.names.deep} — ${Math.floor(milestoneValue(m, stats))} of ${m.threshold}${m.axis === "hours" ? " hours" : " days"}`}
            onClick={() => setPeek(peek === m.id ? null : m.id)}
            onKeyDown={(e) => e.key === "Enter" && setPeek(peek === m.id ? null : m.id)}
          >
            <Concretion seam={frac} />
            {peek === m.id && (
              <g className="den-peek">
                <rect x="-34" y="-38" width="68" height="20" rx="10" fill="var(--sk-peek-bg)" />
                <text x="0" y="-24" textAnchor="middle" className="den-peek-text">
                  {Math.floor(milestoneValue(m, stats))}/{m.threshold}
                  {m.axis === "hours" ? "h" : "d"}
                </text>
              </g>
            )}
          </g>
        )}
      </g>
    );
  };

  return createPortal(
    <div className="sk-collection den" role="dialog" aria-modal="true" aria-label="The den">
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
          <span className="sk-label">The Deep</span>
          <h1 className="sk-collection-title">The Den</h1>
        </div>
      </header>

      <div className="den-scroll" ref={scroller}>
        <svg className="den-scene" viewBox={`0 0 ${SCENE_W} 260`} width={SCENE_W} height="260">
          <TreasureDefs />
          {/* the ledge */}
          <path
            d={`M 20 214 Q ${SCENE_W / 4} 196 ${SCENE_W / 2} 208 T ${SCENE_W - 20} 204`}
            fill="none"
            stroke="var(--sk-ledge)"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d={`M 20 214 Q ${SCENE_W / 4} 196 ${SCENE_W / 2} 208 T ${SCENE_W - 20} 204 L ${SCENE_W - 20} 260 L 20 260 Z`}
            fill="var(--sk-ledge-fill)"
          />
          {/* the den mouth */}
          <ellipse cx={SCENE_W / 2} cy="224" rx="46" ry="13" fill="#02040a" stroke="var(--sk-tether)" strokeWidth="1" />

          {/* pending retrieval: the glowing shell Inky left at the mouth */}
          {pending.length > 0 && !queue && (
            <g
              className="den-slot den-pending"
              transform={`translate(${SCENE_W / 2} 214)`}
              role="button"
              tabIndex={0}
              aria-label={`${pending.length} retrieval${pending.length === 1 ? "" : "s"} waiting — open`}
              onClick={startRetrievals}
              onKeyDown={(e) => e.key === "Enter" && startRetrievals()}
            >
              <circle r="26" fill="var(--sk-hero-glow)" opacity="0.12" className="den-pending-glow" />
              <g transform="scale(1.3)">
                <Concretion seam={1} />
              </g>
              {pending.length > 1 && (
                <text x="0" y="30" textAnchor="middle" className="den-peek-text">
                  ×{pending.length}
                </text>
              )}
            </g>
          )}

          {/* the hoard */}
          {HOUR_MILESTONES.map((m, i) => renderSlot(m, i))}
          {STREAK_MILESTONES.map((m, i) => renderSlot(m, i))}

          {/* Inky, idling beside your nearest in-progress shell */}
          <g transform={`translate(${inkyAt.x} ${inkyAt.y}) scale(0.42)`}>
            <g className="den-inky">
              <InkyBody />
            </g>
          </g>
        </svg>
      </div>
      <p className="den-hint">
        {pending.length > 0
          ? "Something is waiting at the den mouth."
          : nearest
            ? `Nearest: ${nearest.names.deep} — ${Math.floor(milestoneValue(nearest, stats))}/${nearest.threshold}${nearest.axis === "hours" ? "h" : "d"}`
            : "The den is complete."}
      </p>

      {/* earned-treasure inspection: lift into the light, no re-pry */}
      {lifted && (
        <button className="den-lift" onClick={() => setLifted(null)} aria-label="Put it back">
          <svg viewBox="0 0 200 150" aria-hidden="true">
            <TreasureDefs />
            <circle cx="100" cy="64" r="44" fill="var(--sk-hero-glow)" opacity="0.12" />
            <g transform="translate(100 64) scale(2.2)">
              <g className="cer-turn">
                <TreasureArt id={lifted.id} />
              </g>
            </g>
          </svg>
          <span className="cer-card-name">{lifted.names.deep}</span>
          <span className="cer-card-sub">
            {lifted.axis === "hours" ? `${lifted.threshold} hours at depth` : `${lifted.threshold} consecutive days`}
          </span>
        </button>
      )}

      {vignette === "hatch" && (
        <HatchVignette
          onDone={() => {
            useDeepState.getState().markHatchSeen();
            setVignette(null);
          }}
        />
      )}
      {vignette === "encounter" && (
        <EncounterVignette
          hours={stats.lifetimeMin / 60}
          onDone={() => {
            useDeepState.getState().markEncounterSeen();
            setVignette(null);
          }}
        />
      )}

      {queue && queue.length > 0 && (
        <Ceremony
          key={queue[0].id}
          milestone={queue[0]}
          skinName={queue[0].names.deep}
          abbreviated={queue[0].id !== fullCeremonyId.current}
          onDone={finishOne}
        />
      )}
    </div>,
    document.body,
  );
}
