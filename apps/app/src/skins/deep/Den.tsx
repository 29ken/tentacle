/**
 * The Den ("the Ledge") — The Deep's collection, as a place instead of a list.
 * Heavy accreted treasures (hours) REST on the basalt shelf in a tier arc;
 * light-line pieces (streak) FLOAT above on kelp tethers. Locked rungs sit in
 * place as crusted concretions whose glow seams lengthen with progress —
 * anticipation rendered in the crust. Inky holds his spot on the shelf and
 * blinks there; POKE him and he swims off to another one, more often than not
 * beside whichever shell you're closest to opening — that is the only nudge
 * this system gives (see denWander).
 *
 * Also the ceremony gate: the one-time vignettes (hatch / first encounter)
 * play here, and pending retrievals surface as a glowing shell at the den
 * mouth — mined, not shown.
 *
 * Portalled to <body> (same stacking lesson as SkinCollection).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { impactMedium, tapLight } from "../../ui/haptics.ts";
import {
  HOUR_MILESTONES,
  MILESTONES,
  STREAK_MILESTONES,
  isEarned,
  milestoneFrac,
  milestoneValue,
  depthLevel,
  lightLevel,
  type HeroStats,
  type Milestone,
} from "../milestones.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { useHistory } from "../../state/useHistory.ts";
import { useLocalStateComplete } from "../../state/syncStatus.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { dayKey } from "../../state/studioTime.ts";
import { awardItems, pendingAwards, useDeepAwards, type AwardItem } from "./awards.ts";
import { itemPx, placeDen, type DenItem, type PlacedItem } from "./denLayout.ts";
import {
  DEN_INKY_VH,
  WANDER_BOUNDS,
  boundsFor,
  nextDenSpot,
  swimMs,
  type Spot,
} from "./denWander.ts";
import { Den3D } from "./three/Den3D.tsx";
import { Hatchery } from "./Hatchery.tsx";
import { treasureImg } from "./treasureImg.ts";
import { pendingCeremonies, useDeepState, useInkyGrowth } from "./deepState.ts";
import { inkyStage } from "./inkyStages.ts";
import { Ceremony, EncounterVignette, HatchVignette, type CeremonyItem } from "./Ceremony.tsx";
import { InkyBlink, InkyImage, useBlink, useInkyLooks, usePokeGesture } from "./InkyHero.tsx";
import { TreasureViewer3D } from "./three/CeremonyStage3D.tsx";
import { Concretion, TreasureArt, TreasureDefs } from "./treasures.tsx";

/** A milestone rung dressed for the ceremony stage / the lift overlay. */
function milestoneItem(m: Milestone): CeremonyItem {
  return {
    id: m.id,
    artId: m.id,
    name: m.names.deep,
    subtitle:
      m.axis === "hours" ? `${m.threshold} hours at depth` : `${m.threshold} consecutive days`,
  };
}

export function Den({
  stats,
  onClose,
}: {
  stats: HeroStats;
  onClose: () => void;
}) {
  const deep = useDeepState();
  const growth = useInkyGrowth(stats);
  const look = useInkyLooks();
  const awards = useDeepAwards();
  const [vignette, setVignette] = useState<"hatch" | "encounter" | null>(null);
  const [queue, setQueue] = useState<CeremonyItem[] | null>(null); // active ceremony run
  const [lifted, setLifted] = useState<CeremonyItem | null>(null); // earned treasure inspection
  const [liftSvg, setLiftSvg] = useState(false); // WebGL refused → SVG turntable
  const [scene3d, setScene3d] = useState(true); // the shelf renders in 3D until WebGL says no
  const [peek, setPeek] = useState<string | null>(null); // locked shell fraction chip
  const [hatchery, setHatchery] = useState(false); // the draw, over the shelf
  const scroller = useRef<HTMLDivElement | null>(null);
  // The rarest rung of a run gets the full approach; the rest play abbreviated.
  const fullCeremonyId = useRef<string | null>(null);

  // Adoption + the honors scan are idempotent; the vignettes play once, here.
  // Both refuse to run until the account's data has finished landing, so this
  // re-runs when it does rather than deciding once against a half-restored
  // device — which is what made a second phone hatch Inky all over again.
  const restored = useLocalStateComplete(useCommunityAuth((s) => s.token));
  useEffect(() => {
    deep.ensureAdopted(stats);
    useDeepAwards
      .getState()
      .sync(useHistory.getState().runs, useStudioSession.getState().totals, dayKey());
    const s = useDeepState.getState();
    if (!s.encounterSeen && s.adopted != null) setVignette("encounter");
    else if (!s.hatchSeen && inkyStage(stats) !== "egg") setVignette("hatch");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on open, and again once restored
  }, [restored]);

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

  // One unified retrieval queue: ladder rungs first (rarest leads), then the
  // playing honors, oldest kind first.
  const pending: CeremonyItem[] = [
    ...pendingCeremonies(stats, deep.collected).map(milestoneItem),
    ...pendingAwards(awards),
  ];

  // Inky idles beside the closest-to-open locked shell (or by the den mouth).
  const nearest = useMemo(() => {
    const locked = [...HOUR_MILESTONES, ...STREAK_MILESTONES].filter((m) => !isEarned(m, stats));
    if (locked.length === 0) return null;
    return locked.reduce((a, b) => (milestoneFrac(b, stats) > milestoneFrac(a, stats) ? b : a));
  }, [stats]);
  // Everything on one shelf, in screen fractions: the light line floats, the
  // accretion line rests, the playing honors line the near ledge.
  const placed = useMemo(() => {
    const rung = (m: Milestone): DenItem => {
      const earned = isEarned(m, stats);
      const collected = deep.collected.includes(m.id);
      return {
        id: m.id,
        artId: m.id,
        kind: earned ? (collected ? "earned" : "awaiting") : "locked",
        seam: milestoneFrac(m, stats),
        label: earned
          ? `${m.names.deep} — earned`
          : `${m.names.deep} — ${Math.floor(milestoneValue(m, stats))} of ${m.threshold}${m.axis === "hours" ? " hours" : " days"}`,
        peek: earned
          ? undefined
          : `${Math.floor(milestoneValue(m, stats))}/${m.threshold}${m.axis === "hours" ? "h" : "d"}`,
      };
    };
    const honor = (a: AwardItem): DenItem => ({
      id: a.id,
      artId: a.artId,
      kind: a.earned ? "earned" : "locked",
      seam: a.frac ?? 0,
      label: `${a.name} — ${a.subtitle}`,
      peek: a.earned ? a.peek : a.subtitle,
    });
    return placeDen([
      STREAK_MILESTONES.map(rung),
      HOUR_MILESTONES.map(rung),
      awardItems(awards).map(honor),
    ]);
  }, [stats, deep.collected, awards]);

  // Where he keeps coming back to: just off the shoulder of the nearest locked
  // shell, kept clear of the screen edges. Null once there is nothing left to
  // point at, and he simply has the run of the shelf.
  // How much room he leaves himself. At home size he is a quarter of an iPad
  // wide, so a fixed edge margin hung him off the screen; the band is measured
  // from his actual width against the actual stage, and re-measured on a
  // rotation. The poke reads it straight, at the moment of the poke.
  const [bounds, setBounds] = useState(WANDER_BOUNDS);
  // The stage's real box, so the photographed treasures can be drawn at the
  // same size the 3D scene gives the rocks they sit beside (see itemPx).
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const perRow = useMemo(() => {
    const n = new Map<number, number>();
    for (const p of placed) n.set(p.row, (n.get(p.row) ?? 0) + 1);
    return n;
  }, [placed]);
  const home = useMemo<Spot | null>(() => {
    const slot = nearest ? placed.find((p) => p.id === nearest.id) : null;
    if (!slot) return null;
    const b = bounds;
    return { nx: Math.min(b.maxX, Math.max(b.minX, slot.nx + 0.08)), ny: Math.min(b.maxY, Math.max(b.minY, slot.ny - 0.02)) };
  }, [nearest, placed, bounds]);

  // …and he does not stay there for good: POKE him and he glides off to another
  // clear spot. He moves because the player touched him, never on a timer — a
  // creature that drifts off by itself while you are reading the shelf is
  // scenery, one that darts when you prod him is a pet. `ms` rides the CSS
  // transition so a long crossing takes longer than a short hop.
  const [swim, setSwim] = useState<Spot & { ms: number }>(() => ({
    ...(home ?? { nx: 0.5, ny: 0.62 }),
    ms: 0,
  }));
  // Where he is headed. Poke him mid-glide and the next hop is measured from
  // the spot he is on his way to, so two fast pokes never fight over one swim.
  const spotRef = useRef<Spot>(swim);
  const pokeInky = () => {
    impactMedium();
    const from = spotRef.current;
    const to = nextDenSpot(from, placed, home, Math.random, bounds);
    spotRef.current = to;
    setSwim({ ...to, ms: swimMs(from, to) });
  };
  const pokeGesture = usePokeGesture(pokeInky);
  // …and he blinks while he waits, exactly as he does on the home screen
  const blink = useBlink();
  useLayoutEffect(() => {
    const measure = () => {
      const stage = scroller.current?.getBoundingClientRect();
      if (!stage) return;
      setStage((s) =>
        s.w === stage.width && s.h === stage.height ? s : { w: stage.width, h: stage.height },
      );
      // the same number the CSS uses, read from the same place, so the band
      // he may roam in can never disagree with the size he is drawn at
      const vh =
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--inky-home-vh")) ||
        DEN_INKY_VH;
      const inkyPx = (vh / 100) * window.innerHeight;
      const next = boundsFor(inkyPx, stage.width, stage.height);
      setBounds((b) =>
        b.minX === next.minX && b.maxX === next.maxX && b.minY === next.minY && b.maxY === next.maxY ? b : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [stats]);

  const startRetrievals = () => {
    tapLight();
    fullCeremonyId.current = pending[0]?.id ?? null;
    setQueue(pending);
  };

  const finishOne = () => {
    if (!queue || queue.length === 0) return setQueue(null);
    const [done, ...rest] = queue;
    // Route to the right ledger: ladder rungs live in deepState, honors in awards.
    if (MILESTONES.some((m) => m.id === done.id)) deep.markCollected(done.id);
    else useDeepAwards.getState().markCollected(done.id);
    setQueue(rest.length > 0 ? rest : null);
  };

  const openLift = (it: PlacedItem) => {
    tapLight();
    const m = MILESTONES.find((x) => x.id === it.id);
    setLifted(
      m
        ? milestoneItem(m)
        : { id: it.id, artId: it.artId, name: it.label.split(" — ")[0], subtitle: it.label.split(" — ")[1] ?? "" },
    );
  };

  return createPortal(
    <div
      className="sk-collection den"
      role="dialog"
      aria-modal="true"
      aria-label="The den"
      // The same two dials the home screen reads. They cannot be inherited —
      // the den is portalled to <body>, outside .sk-home — so it takes them
      // directly. Down here the LIGHT line does the work the concept always
      // promised it would: your streak is what lights the ledge.
      style={
        {
          "--sk-depth": depthLevel(stats),
          "--sk-lume": lightLevel(stats),
          // …and his edition, so he is the same Inky here as on the home
          // screen. This cameo used to be a flat clamp, which meant a
          // hatchling and a 300-hour Inky were the same size on the ledge.
          // the WITNESSED size (useInkyGrowth), so a growth still waiting on
          // the home screen isn't given away by the cameo down here
          "--inky-scale": growth.scale,
        } as CSSProperties
      }
    >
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

      {/* The draw lives off the den rather than on the home screen: the hoard,
          the shop and the Hatchery are three things practice was worth, in two
          purses, and keeping them one tap apart stops the shelf from becoming a
          shop front.
          A NAMED bar directly under the header, not a glyph in its corner: as an
          icon nobody found it, and the den's own shelf holds pearls and shells,
          so a player looking for a hat has no reason to guess that a ★ up in the
          header is where the hats are. The star is the Hatchery's own purse; ✦
          already means glimmers in the field. */}
      <button
        className="den-hatchery-btn"
        aria-label="Open the Hatchery"
        onClick={() => {
          tapLight();
          setHatchery(true);
        }}
      >
        <span className="den-hatchery-star" aria-hidden="true">
          ★
        </span>
        <span className="den-hatchery-text">
          <span className="den-hatchery-title">The Hatchery</span>
          <span className="den-hatchery-sub">Draw for hats, eyes and colours</span>
        </span>
        <span className="den-hatchery-go" aria-hidden="true">
          ›
        </span>
      </button>

      {/* The shelf: real objects in one WebGL context, with DOM hit targets on
          the very same screen fractions (see denLayout). */}
      <div className={["den-stage", scene3d ? "has-3d" : ""].join(" ")} ref={scroller}>
        {scene3d && <Den3D items={placed} onUnavailable={() => setScene3d(false)} />}

        {placed.map((it) => (
          <button
            key={it.id}
            className={["den-hit", `is-${it.kind}`, peek === it.id ? "is-peeking" : ""].join(" ")}
            style={{
              left: `${it.nx * 100}%`,
              top: `${it.ny * 100}%`,
              // the shelf's one size rule, in px — the same budget the 3D scene
              // scales its rocks by, so a photographed treasure is drawn as the
              // same size of object as the crusted one next to it. Withheld
              // until the stage has been measured; the CSS fallback covers that
              // single frame rather than collapsing every piece to nothing.
              ...(stage.w > 0
                ? { ["--den-piece" as string]: `${itemPx(perRow.get(it.row) ?? 1, stage)}px` }
                : null),
            }}
            aria-label={it.label}
            onClick={() => (it.kind === "earned" ? openLift(it) : setPeek(peek === it.id ? null : it.id))}
          >
            {it.kind === "earned" && treasureImg(it.artId) ? (
              <img
                className="den-photo"
                src={treasureImg(it.artId)}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
            ) : (
              <svg className="den-hit-art" viewBox="-20 -20 40 40" aria-hidden="true">
                <TreasureDefs />
                {it.kind === "earned" ? <TreasureArt id={it.artId} /> : <Concretion seam={it.seam} />}
              </svg>
            )}
            {it.peek && peek === it.id && <span className="den-chip">{it.peek}</span>}
          </button>
        ))}

        {/* Inky on the shelf — poke him and he swims somewhere else, often past
            whatever you are closest to opening, never parked on it */}
        <InkyImage
          className="den-inky"
          src={look.src}
          parts={look.parts}
          style={{
            // clamped here as well as when spots are drawn, so a spot chosen
            // before the stage was measured — or before a rotation — still
            // paints him fully on screen rather than half off the edge
            left: `${Math.min(bounds.maxX, Math.max(bounds.minX, swim.nx)) * 100}%`,
            top: `${Math.min(bounds.maxY, Math.max(bounds.minY, swim.ny)) * 100}%`,
            ["--den-swim-ms" as string]: `${swim.ms}ms`,
          }}
        >
          <InkyBlink look={look} blink={blink} />
          {/* The poke itself: a disc over his body, not his whole canvas — see
              .den-poke. It rides pointerup like the home screen's (a phone
              swallows the click of a thumb that drifted), so the keyboard needs
              its own way in. */}
          <button
            className="den-poke"
            aria-label="Poke Inky"
            {...pokeGesture}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault(); // …and no second poke from the click it would fire
              pokeInky();
            }}
          />
        </InkyImage>

        {/* what Inky brought back, waiting at the den mouth */}
        {pending.length > 0 && !queue && (
          <button className="den-pending" onClick={startRetrievals}>
            <span className="den-pending-shell" aria-hidden="true">
              <svg viewBox="-20 -20 40 40">
                <TreasureDefs />
                <Concretion seam={1} />
              </svg>
            </span>
            <span className="den-pending-label">
              {pending.length === 1 ? "Something is waiting" : `${pending.length} waiting`}
            </span>
          </button>
        )}
      </div>
      <p className="den-hint">
        {pending.length > 0
          ? "Tap the shell at the den mouth."
          : nearest
            ? `Nearest: ${nearest.names.deep} — ${Math.floor(milestoneValue(nearest, stats))}/${nearest.threshold}${nearest.axis === "hours" ? "h" : "d"}`
            : "The den is complete."}
      </p>

      {/* earned-treasure inspection: lift into the light, no re-pry */}
      {lifted && (
        <button className="den-lift" onClick={() => setLifted(null)} aria-label="Put it back">
          {treasureImg(lifted.artId) ? (
            <img className="den-lift-photo" src={treasureImg(lifted.artId)} alt="" aria-hidden="true" />
          ) : !liftSvg ? (
            <TreasureViewer3D artId={lifted.artId} onUnavailable={() => setLiftSvg(true)} />
          ) : (
            <svg viewBox="0 0 200 150" aria-hidden="true">
              <TreasureDefs />
              <circle cx="100" cy="64" r="44" fill="var(--sk-hero-glow)" opacity="0.12" />
              <g transform="translate(100 64) scale(2.2)">
                <g className="cer-turn">
                  <TreasureArt id={lifted.artId} />
                </g>
              </g>
            </svg>
          )}
          <span className="cer-card-name">{lifted.name}</span>
          <span className="cer-card-sub">{lifted.subtitle}</span>
        </button>
      )}

      {hatchery && <Hatchery onClose={() => setHatchery(false)} />}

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
          item={queue[0]}
          abbreviated={queue[0].id !== fullCeremonyId.current}
          onDone={finishOne}
        />
      )}
    </div>,
    document.body,
  );
}
