/**
 * The Hatchery's cinematic — one reveal, a run of them, and what a run came to.
 *
 * The tell is COLOUR, and it lands a beat BEFORE the gate opens. That ordering
 * is the whole trick: the player knows what is coming while it is still coming.
 * Everything else scales off that one signal — the descent, the ray count, the
 * pillar, the flash, the held silence, and how long the prize takes to rise.
 *
 * Two refusals live in here and must stay:
 *   · No near-miss. --hx-color commits ONCE, to the true tier, and never
 *     changes. There is no beat where the gate glows gold and settles to purple.
 *     Manufacturing a loss the player never had is the definitional dark
 *     pattern of gacha animation.
 *   · A ten tells you the good news UP FRONT. The run's best rarity floods the
 *     water before the first card, because the whole array is already resolved
 *     — the ledger is written before a single frame renders, so reordering the
 *     DISPLAY cannot touch odds or pity.
 *
 * Split out of Hatchery.tsx so the door and the cinematic stop sharing one
 * file: the door is a form, this is a timeline.
 *
 * THE OPENING IS TRAVEL, not a fade. The camera falls — twelve streaks of
 * water tear past the lens — Inky drops in ahead of it, and when the charge
 * turns he CASTS: a ring leaves him, and six more rush outward past the lens
 * with twelve spokes raking between them, so the lens is flying forward into
 * the gate rather than watching one assemble. Genshin spends its first second
 * falling through a sky, WuWa pushing through rings, HSR tearing down a warp
 * tunnel; all three spend it on motion, and a gate that fades up spends it on
 * nothing.
 *
 * THE WATER IS A PLACE, not a backdrop. A camera pushes in across the charge
 * and three parallax planes move at different rates behind and in front of the
 * gate; a surface hangs far above, murk breathes, a caustic net drifts, and
 * marine snow falls in three depth buckets — all of it already mid-motion on
 * the first frame, because a particle field that switches on at t=0 is the
 * clearest "this is CSS" tell there is.
 *
 * THE SETUP IS THE SAME AT EVERY TIER; only the payoff stretches. Genshin's
 * meteor falls for the same 2.5s whether it is blue or gold — the trail is
 * white until it turns — and that is what makes the turn a MOMENT rather than
 * a starting condition. So descend and charge are one length for every
 * rarity, the shell glows a neutral white-blue through both, and the colour
 * arrives once, at commit. Everything after commit — the hold, the break, the
 * rise — is where a 5★ earns its extra four seconds, and where its own
 * signature plays.
 *
 * THERE IS NO EGG. Wuthering Waves' convene is a GATE: rings of light form,
 * a beam drops through them, the camera pushes in, a flash, the item. Under
 * water that is a tide gate — and since three complaints in a row landed on
 * the same thing, it is now an actual 3D SCENE (three/gateScene.ts) rather
 * than circles being scaled. A scaled circle is not perspective: it stays a
 * perfect circle on the screen plane, every one foreshortens identically, and
 * nothing is ever behind anything, which the eye reads as flat however well
 * it is timed. The rings now sit at real Z down a tunnel the camera flies
 * along, so near ones tower and clip out of frame, far ones stack into a
 * vanishing point, tilted ones read as ellipses and depth fog dissolves the
 * far end. The CSS gate remains as the fallback for a device that cannot give
 * us a GL context.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  impactMedium,
  notifySuccess,
  selectionChanged,
  selectionEnd,
  selectionStart,
  tapLight,
} from "../../ui/haptics.ts";
import { RARITIES, useGacha, type Draw, type Rarity } from "./gacha.ts";
import { BOOSTS, isBoost, type BoostKind } from "./boosts.ts";
import { MULTI, useGlimmers } from "./glimmers.ts";
import { APPROACH_MS, Approach } from "./Approach.tsx";
import { Gate3D } from "./Gate3D.tsx";
import { Art, RANK, STARS, Stars } from "./HatcheryBits.tsx";
import { InkyImage, looksFor } from "./InkyHero.tsx";
import { prizeFace, prizeOf } from "./prize.ts";
import { RANK_NAME, SPARE_AT, rankOf, slotOf, sparesIn } from "./refine.ts";
import { reducedMotion } from "./reducedMotion.ts";
import { useInkyLook } from "./useInkyLook.ts";
import { useTf } from "../../i18n.ts";
import { announce } from "../../ui/announcer.ts";

/**
 * One row per rarity, and nothing else in this file branches on it.
 *
 * The six beat lengths are handed to CSS as custom properties beside
 * --hx-color, so the timeline IS the durations and no rule hardcodes a number.
 * Descend and charge are IDENTICAL down the table — see the header.
 * Time to card: 3★ 4600 · 4★ 5900 · 5★ 9500 ms. Nothing advances itself.
 */
export interface TierLook {
  label: string;
  color: string;
  rays: number;
  /** Rings in the gate. */
  rings: number;
  /** Bubbles shed as the prize rises. */
  bubbles: number;
  /** Star colour for the tier — Genshin and WuWa both use blue/purple/gold. */
  pillar: boolean;
  flash: boolean;
  /** Whether the payoff is Inky wearing it rather than the part sprite. */
  inky: boolean;
  descend: number;
  charge: number;
  commit: number;
  hold: number;
  open: number;
  rise: number;
}

/** How long the approach's colour survives into the first reveal. */
const SEAM_MS = 520;

export const LOOK: Record<Rarity, TierLook> = {
  three: {
    label: "3-Star", color: "#5aa7e6", rays: 0, rings: 3, bubbles: 8,
    pillar: false, flash: false, inky: false,
    descend: 900, charge: 1000, commit: 850, hold: 0, open: 950, rise: 900,
  },
  four: {
    label: "4-Star", color: "#b07be0", rays: 8, rings: 5, bubbles: 12,
    pillar: true, flash: false, inky: true,
    descend: 900, charge: 1000, commit: 950, hold: 500, open: 1050, rise: 1500,
  },
  five: {
    label: "5-Star", color: "#e2b256", rays: 16, rings: 8, bubbles: 18,
    pillar: true, flash: true, inky: true,
    descend: 1100, charge: 1300, commit: 1200, hold: 2000, open: 1300, rise: 2600,
  },
};

/**
 * EVERY 5★ HAS ITS OWN GATE. Wuthering Waves gives each 5★ resonator a bespoke
 * convene clip; nine of these are nine CSS treatments over one four-element
 * DOM shape, mounted from the held silence through the rise. Each says
 * something about the thing being won, and none of them touches the colour
 * rule or the timing — a signature decorates the payoff, it never IS the tell.
 */
export const SIGNATURE: Record<string, string> = {
  crown: "coronet",       // a ring of light descends and settles as a halo
  headphones: "pulse",    // sound rings beating outward, on the beat
  tophat: "spotlight",    // a hard stage cone; the water goes dark around it
  captain: "compass",     // an eight-point rose, slowly turning
  straw: "sunbloom",      // a warm sun disc rising behind, wide soft rays
  glasses: "flare",       // two lens flares sweeping across the frame
  eyepatch: "eclipse",    // a black disc with a burning rim
  "color:rose": "bloom",  // colour blooming outward in petals
  "color:pebble": "ripple", // rings on water, from a stone dropped in
};

/* Before the colour arrives the gate is a neutral white-blue (#cfe3f5, set on
   .hx-gate in CSS), the same at every tier, so the turn at commit is visible
   even on a common whose own colour is close to the water's teal — Genshin's
   "whiter trail before it turns gold". `is-lit` on the root is the turn. */

/**
 * Mid-run reveals play at this fraction of their full timeline and drop the
 * descent, but they KEEP the held silence — one scalar, so the tier table
 * stays one row per rarity.
 *
 * 0.65 rather than the old 0.44: the reveal no longer advances itself, so the
 * pace is the child's, and a beat too quick to read was the complaint.
 */
const PACE_BRIEF = 0.65;
/** Reduced motion: every beat still fires, only the timings collapse. */
const CALM_MS = { start: 0, end: 90, open: 150, card: 260 };

type Phase = "descend" | "charge" | "commit" | "hold" | "open" | "rise" | "card";

/** The beats of one reveal at a given pace, as (ms, phase) plus haptic hooks. */
function beatsOf(look: TierLook, pace: number, brief: boolean) {
  const D = brief ? 0 : Math.round(look.descend * pace);
  const C = Math.round(look.charge * pace);
  const M = Math.round(look.commit * pace);
  const H = Math.round(look.hold * pace);
  const O = Math.round(look.open * pace);
  const R = Math.round(look.rise * pace);
  return { D, C, M, H, O, R, total: D + C + M + H + O + R };
}

function Rays({ n, color }: { n: number; color: string }) {
  const rays = useMemo(
    () => Array.from({ length: n }, (_, i) => ({ a: (360 / n) * i + (i % 2) * 6, d: (i % 5) * 0.045 })),
    [n],
  );
  return (
    <div className="hx-rays" aria-hidden="true">
      {rays.map((r, i) => (
        <span
          key={i}
          className="hx-ray"
          // Bright at the centre and still bright past the gate's edge before it
          // goes. Running the gradient the other way puts all the light under
          // the shell, where none of it shows.
          style={{
            rotate: `${r.a}deg`,
            background: `linear-gradient(to top, ${color} 0%, ${color} 42%, transparent 100%)`,
            animationDelay: `${r.d}s`,
          }}
        />
      ))}
    </div>
  );
}

/** Marine snow — three depth buckets, deterministic, mid-flight at mount.
 *  Uniform particles read as confetti; contrast falls with distance BEFORE
 *  brightness does, so far flakes are small, dim, slow and SHARP. Every flake
 *  carries a NEGATIVE animation-delay so the field is never seen to start.
 *  The strides are irrationals, so there is no Math.random anywhere in here. */
const SNOW = [
  { cls: "hx-snow-far", n: 10, size: 1.4, op: 0.26, fall: 26, sway: 7.5 },
  { cls: "hx-snow-mid", n: 8, size: 2.2, op: 0.42, fall: 16, sway: 5.3 },
  { cls: "hx-snow-near", n: 4, size: 3.4, op: 0.58, fall: 9.5, sway: 3.7 },
] as const;

function Snow({ bucket }: { bucket: (typeof SNOW)[number] }) {
  const flakes = useMemo(
    () =>
      Array.from({ length: bucket.n }, (_, i) => ({
        left: ((i * 0.6180339887) % 1) * 100,
        delay: -((i * 0.7548776662) % 1) * bucket.fall,
        sdelay: -((i * 0.5698402909) % 1) * bucket.sway,
      })),
    [bucket],
  );
  return (
    <div className={`hx-snow ${bucket.cls}`} aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          className="hx-flake"
          style={
            {
              left: `${f.left.toFixed(2)}%`,
              ["--f-size"]: `${bucket.size}px`,
              ["--f-op"]: bucket.op,
              ["--f-dur"]: `${bucket.fall}s`,
              ["--f-sway"]: `${bucket.sway}s`,
              ["--f-delay"]: `${f.delay.toFixed(2)}s`,
              ["--f-sdelay"]: `${f.sdelay.toFixed(2)}s`,
            } as CSSProperties
          }
        >
          <i />
        </span>
      ))}
    </div>
  );
}

/** The vent. A sealed shell has just been opened, so the trapped gas escapes —
 *  the ONLY place in the Deep where a bubble is a consequence rather than a
 *  decoration, which is why there are none anywhere else in the skin.
 *  Log-biased sizes (many small, few large, BIGGEST FIRST, because the top of
 *  the shell vents first), sub-linear speed (the largest is 1.35x the fastest,
 *  not 3x, because rise velocity plateaus with radius), and only bubbles above
 *  the onset diameter wobble. Foam-white at every tier: this is gas, not light. */
function Bubbles({ n, half }: { n: number; half: "back" | "front" }) {
  const bubs = useMemo(
    () =>
      Array.from({ length: n }, (_, i) => {
        const r = n > 1 ? i / (n - 1) : 0;
        const size = 16 * Math.pow(5 / 16, Math.pow(r, 0.62));
        return {
          i,
          size,
          dur: 1400 / (0.62 + 0.38 * (size / 16)),
          delay: 11 * Math.pow(i, 1.6),
          x: 14 * Math.cos(i * 2.39996), // golden-angle emission disc
          travel: -(26 + (i % 7) * 4), // vh — they do not all arrive together
          wob: 220 + size * 11, // bigger means LOWER frequency
          amp: size * 0.6,
          wdelay: -((i * 0.5698402909) % 1) * (220 + size * 11),
        };
      }).filter((bb) => (half === "front" ? bb.i % 2 === 0 : bb.i % 2 === 1)),
    [n, half],
  );
  return (
    <div className={`hx-bubbles is-${half}`} aria-hidden="true">
      {bubs.map((bb) => (
        <span
          key={bb.i}
          className={`hx-bub${bb.size >= 9 ? " is-wob" : ""}`}
          style={
            {
              ["--b-size"]: `${bb.size.toFixed(1)}px`,
              ["--b-dur"]: `${Math.round(bb.dur)}ms`,
              ["--b-delay"]: `${Math.round(bb.delay)}ms`,
              ["--b-x"]: `${bb.x.toFixed(1)}px`,
              ["--b-travel"]: `${bb.travel}vh`,
              ["--b-wob"]: `${Math.round(bb.wob)}ms`,
              ["--b-wdelay"]: `${Math.round(bb.wdelay)}ms`,
              ["--b-amp"]: `${bb.amp.toFixed(1)}px`,
            } as CSSProperties
          }
        >
          <i />
        </span>
      ))}
    </div>
  );
}

/**
 * THE DIVE. Twelve streaks of water tearing past the lens, upward, because the
 * camera is falling. Genshin opens by falling through a sky and HSR by tearing
 * down a warp tunnel; both spend their first second on TRAVEL, and a gate that
 * merely fades up spends it on nothing. Deterministic, and already mid-flight
 * on the first frame — a streak field seen to start is a streak field that
 * reads as CSS.
 */
function Dive() {
  const lines = useMemo(
    () =>
      Array.from({ length: 22 }, (_, i) => ({
        left: ((i * 0.6180339887) % 1) * 100,
        delay: -((i * 0.7548776662) % 1) * 620,
        len: 12 + ((i * 0.5698402909) % 1) * 30,
        dur: 380 + ((i * 0.4142135624) % 1) * 260,
        // near streaks are thicker, brighter and faster — the only depth cue a
        // line has, and without it twenty-two of them read as rain on a window
        near: i % 3 === 0,
      })),
    [],
  );
  return (
    <div className="hx-dive" aria-hidden="true">
      {lines.map((l, i) => (
        <i
          key={i}
          className={l.near ? "is-near" : ""}
          style={
            {
              left: `${l.left.toFixed(2)}%`,
              ["--l-len"]: `${(l.near ? l.len * 1.5 : l.len).toFixed(1)}vh`,
              ["--l-dur"]: `${Math.round(l.near ? l.dur * 0.7 : l.dur)}ms`,
              ["--l-delay"]: `${Math.round(l.delay)}ms`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

/**
 * THE WARP. Six rings rushing outward PAST the lens and twelve spokes raking
 * with them: the camera is flying forward into the gate, which is WuWa's
 * push-through-the-rings and HSR's tunnel. This is the beat that used to be a
 * static ring fading up.
 */
function Warp() {
  return (
    <div className="hx-warp" aria-hidden="true">
      <div className="hx-warp-rings">
        {Array.from({ length: 6 }, (_, i) => (
          <i key={i} style={{ ["--i" as string]: i } as CSSProperties} />
        ))}
      </div>
      <div className="hx-warp-spokes">
        {Array.from({ length: 12 }, (_, i) => (
          <i key={i} style={{ ["--i" as string]: i, rotate: `${i * 30}deg` } as CSSProperties} />
        ))}
      </div>
    </div>
  );
}

/**
 * The tide gate: rings of light in the water, a core, and whatever stands in
 * it. Ring i of n spans 24%…86% of the gate; every other ring is dashed so the
 * slow turn reads. The colour is the gate's `color`, so one transition on one
 * element is the whole colour turn.
 */
function Gate({ rings, children }: { rings: number; children?: ReactNode }) {
  return (
    <div className="hx-gate" aria-hidden="true">
      <div className="hx-rings">
        {Array.from({ length: rings }, (_, i) => (
          <i
            key={i}
            className={`hx-ring${i % 2 ? " is-dash" : ""}`}
            style={{ ["--i"]: i, ["--n"]: rings, ["--s"]: (0.24 + (0.62 * i) / (rings - 1)).toFixed(3) } as CSSProperties}
          />
        ))}
      </div>
      <div className="hx-core" />
      {children}
    </div>
  );
}

export function Reveal({
  draw,
  brief,
  solo,
  onDone,
}: {
  draw: Draw;
  /** A mid-run reveal: quicker, no descent, no held silence, self-advancing. */
  brief: boolean;
  /** The whole run was this one draw, so the card carries the denouement a
   *  Summary would otherwise give it. Without this the rarest outcome — a
   *  single legendary — is also the shortest, dismissing straight to the door. */
  solo?: boolean;
  onDone: () => void;
}) {
  const calm = reducedMotion();
  const setPart = useInkyLook((s) => s.setPart);
  const setColorway = useInkyLook((s) => s.setColorway);
  const look = LOOK[draw.rarity];
  const pace = brief ? PACE_BRIEF : 1;
  const b = beatsOf(look, pace, brief);
  const [phase, setPhase] = useState<Phase>(calm ? "card" : b.D > 0 ? "descend" : "charge");
  const timers = useRef<number[]>([]);
  const scrubOpen = useRef(false);
  /** The shell actually broke. A skip from `charge` must not vent bubbles from
   *  a gate that never opened. */
  const opened = useRef(false);
  const face = useInkyLook((s) => s.face);
  const colorway = useInkyLook((s) => s.colorway);

  const clear = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  /** Run the reveal to its card. Two haptics, both correct — never a burst of
   *  the ones that were skipped. */
  const skip = () => {
    clear();
    if (scrubOpen.current) {
      selectionEnd();
      scrubOpen.current = false;
    }
    notifySuccess();
    setPhase("card");
  };

  useEffect(() => {
    const at = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));

    if (calm) {
      // Compress and keep, never delete: every outcome haptic still fires. The
      // rarity still reads, because it was never carried by movement — the
      // card's rim, its tier label and the thumb's glow all carry it.
      selectionStart();
      at(CALM_MS.end, () => selectionEnd());
      at(CALM_MS.open, () => impactMedium());
      at(CALM_MS.card, () => notifySuccess());
      return clear;
    }

    const startCharge = () => {
      selectionStart();
      scrubOpen.current = true;
      setPhase("charge");
    };
    // the cast leaves him a third of the way into the charge
    at(b.D + 0.3 * b.C, () => impactMedium());
    if (b.D > 0) {
      at(b.D, () => {
        tapLight();
        startCharge();
      });
    } else {
      startCharge();
    }

    // Three GENUINELY quickening ticks — gaps of 0.34 / 0.32 / 0.22. The old
    // 0.25/0.55/0.85 gave 0.25 / 0.30 / 0.30, which decelerates: the opposite of
    // what its own comment claimed.
    //
    // ONE tick when brief, and it is required rather than a nicety: at the brief
    // pace a common's charge is 308ms, so three ticks would land 105/203/271ms —
    // gaps of 98ms and 68ms, at and below the ~100ms floor where iOS Core
    // Haptics stops resolving separate taps. They merge into one rumble, which
    // is worse than a single clean tick.
    if (brief) {
      at(b.D + 0.6 * b.C, () => selectionChanged());
    } else {
      at(b.D + 0.34 * b.C, () => selectionChanged());
      at(b.D + 0.66 * b.C, () => selectionChanged());
      at(b.D + 0.88 * b.C, () => selectionChanged());
    }

    const tCommit = b.D + b.C;
    at(tCommit, () => {
      setPhase("commit");
      selectionEnd(); // closes the scrub the charge opened
      scrubOpen.current = false;
    });
    // Was `tCommit + 120 * pace` — 29% into a short commit but 13% into a long
    // one. 0.55 lands exactly as the colour crossfade completes, so the tap
    // confirms what the player has just finished seeing.
    at(tCommit + 0.55 * b.M, () => (look.pillar || look.flash ? impactMedium() : selectionChanged()));

    const tHold = tCommit + b.M;
    if (b.H > 0) at(tHold, () => setPhase("hold")); // deliberately NO haptic

    const tOpen = tHold + b.H;
    at(tOpen, () => {
      opened.current = true;
      setPhase("open");
      impactMedium();
    });

    const tRise = tOpen + b.O;
    if (b.R > 0) {
      at(tRise, () => setPhase("rise"));
      // Was `tRise + 200 * pace`, which against a long rise fires with the prize
      // 11% up the frame and most of a second before it is fully visible. 0.80
      // is the crest of the drag arrest — you feel the arrival, not the launch.
      if (look.pillar || look.flash) at(tRise + 0.8 * b.R, () => impactMedium());
    }

    at(b.total, () => {
      setPhase("card");
      notifySuccess();
    });
    return clear;
    // one staging per draw; the parent remounts with a fresh key per reveal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // NOTHING ADVANCES ITSELF. Every card waits for a tap — the run is the
  // child's to walk through, and a card that dismissed itself after 520ms was
  // gone before a five-year-old had read the name. "Reveal all" is still there
  // for anyone who wants the grid now, so this is a pace, not a toll.

  // The star stamp, felt: one tick per star as it lands, and the fourth star
  // of a legendary lands with weight. The timings match .is-stamp in CSS.
  useEffect(() => {
    if (phase !== "card" || calm) return;
    const n = STARS[draw.rarity];
    // matches Stars() in HatcheryBits: 110ms apart, and a 5★'s last star waits
    // an extra 260ms so the tick under it lands alone
    const ts = Array.from({ length: n }, (_, i) =>
      window.setTimeout(
        () => (i === n - 1 && n === 5 ? impactMedium() : selectionChanged()),
        160 + i * 110 + (i === n - 1 && n === 5 ? 260 : 0),
      ),
    );
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // A 5★'s turn cannot be tapped away: from the colour arriving to the end of
  // the held silence, a tap does nothing. Before it, a tap skips (the card
  // still carries the colour, so the tell is never hidden); after it, the
  // signature and the rise can be skipped like anything else.
  // "Reveal all" is untouched — a run is never a trap.
  const locked = draw.rarity === "five" && (phase === "commit" || phase === "hold");

  const prize = prizeOf(draw.key);
  const potion = isBoost(draw.key);
  // The reveal, spoken through the app's one permanent live region (ui/announcer
  // .ts) the moment the card is up — not by a role on the card, which mounts with
  // the prize already inside and so is the change a screen reader skips. The
  // card IS the reveal: nothing is given away early by saying its tier and name
  // here, and a player who cannot see the art has no other way to learn what
  // the water gave up. Both are the card's own text nodes, so their dictionary
  // entries serve the announcement.
  useEffect(() => {
    if (phase === "card") announce(look.label, prize.name);
  }, [phase, look.label, prize.name]);
  const lit = phase !== "descend" && phase !== "charge"; // the colour is out
  // forceBuilt, so an uncustomised Inky still renders through the part layers —
  // otherwise the flat colourway sprite would show him WITHOUT the prize on.
  const worn = look.inky ? prizeFace({ face, colorway, updatedAt: null }, draw.key) : null;
  const wornLook = worn ? looksFor(worn.face, worn.colorway, true) : null;
  // the summoner: the player's own Inky, exactly as they have him
  const mine = looksFor(face, colorway);
  // this 5★'s own gate, if it has one
  const sig = draw.rarity === "five" ? SIGNATURE[draw.key] : undefined;
  // The flat DOM light — the ray fan and the light pillar — is the CSS gate's
  // payoff. Drawn over a perspective tunnel it is a set of straight lines that
  // ignore the vanishing point, so it goes the moment the scene is up.
  const [gl, setGl] = useState(false);

  // Nine mid-run reveals never mount the water column — it is the one thing in
  // here that costs per-frame work, and a brief reveal is over before a player
  // could read a place.
  const water = !brief;
  const bub = brief ? Math.min(look.bubbles, 6) : look.bubbles;
  const showBubbles = phase === "open" || phase === "rise" || (phase === "card" && opened.current);
  // The caustic net and the ray fan are NEVER on screen together. That is a
  // budget decision and a dramaturgical one: the water is a place while nothing
  // else is happening, and gets out of the way for the one loud gesture.
  const showCaustics = water && phase !== "open" && phase !== "rise" && phase !== "card";

  const vars = {
    ["--hx-color"]: look.color,
    ["--hx-descend"]: `${b.D}ms`,
    ["--hx-charge"]: `${b.C}ms`,
    ["--hx-commit"]: `${b.M}ms`,
    ["--hx-hold"]: `${b.H}ms`,
    ["--hx-open"]: `${b.O}ms`,
    ["--hx-rise"]: `${b.R}ms`,
  } as CSSProperties;

  return (
    <div
      className={`hx-reveal is-${phase} is-${draw.rarity}${lit ? " is-lit" : ""}`}
      style={vars}
      role="button"
      tabIndex={0}
      aria-label={phase === "card" ? `${look.label}: ${prize.name}. Tap to continue.` : locked ? look.label : "Tap to skip"}
      onClick={phase === "card" ? onDone : locked ? undefined : skip}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (phase === "card") onDone();
        else if (!locked) skip();
      }}
    >
      {/* THE CAMERA. It pushes in across the charge, inhales through the hold
          and pulls back over the rise. The card and the skip hint sit OUTSIDE
          it deliberately — they are the two things a camera push must not
          touch. Everything inside is `absolute`, never `fixed`: this element
          carries a transform, so a fixed descendant would re-anchor to its
          SCALED box, which looks almost right, which is worse than a break. */}
      {!calm && (
        <div className="hx-cam" aria-hidden="true">
          {/* THE FLAT LAYER, back half — everything here has no camera of its
              own, so it fakes .hx-cam's push with its own scale(). See
              deep.css's .hx-flat for why the canvas below is not in here. */}
          <div className="hx-flat">
            <div className="hx-far">
              {water && <div className="hx-murk" />}
              {water && <div className="hx-surface" />}
              {phase === "descend" && <Dive />}
              {showCaustics && (
                <div className="hx-caustics is-back">
                  <div className="hx-caustic-a" />
                </div>
              )}
              {water && <Snow bucket={SNOW[0]} />}
              {water && <Snow bucket={SNOW[1]} />}
            </div>

            {phase === "open" && look.flash && <div className="hx-flash" aria-hidden="true" />}
            {!gl && (phase === "open" || phase === "rise" || phase === "card") && look.rays > 0 && (
              <Rays n={look.rays} color={look.color} />
            )}
            {!gl && (phase === "open" || phase === "rise" || phase === "card") && look.pillar && (
              <div className="hx-pillar" aria-hidden="true" />
            )}
          </div>

          {/* THE GATE IS A 3D SCENE. A perspective tunnel the camera actually
              flies down: rings at real Z, depth fog, plankton streaming, the
              prize rising out of the distance. Deliberately NOT inside
              .hx-flat — gateScene.ts drives its own real camera, and it must
              not also inherit the flat layer's fake push (see deep.css). The
              CSS gate is kept as the fallback and renders only when a GL
              context cannot be had — see Gate3D. */}
          {phase !== "card" && (
            <Gate3D
              onReady={setGl}
              phase={phase}
              opts={{
                color: look.color,
                rings: look.rings,
                thumb: prize.thumb || undefined,
                swatch: prize.swatch ?? undefined,
                sig,
              }}
              fallback={
                <div className="hx-flat">
                  {(phase === "charge" || phase === "commit") && <Warp />}
                  <Gate rings={look.rings}>
                    {(phase === "open" || phase === "rise") && <div className="hx-beam" />}
                  </Gate>
                </div>
              }
            />
          )}

          {/* THE FLAT LAYER, front half — unconditional across every phase
              including "card", exactly as before: the vent bubbles keep
              rising after the card has already appeared. Only the pieces that
              belong to Gate3D's old slot (Inky, the signature) carry their
              own phase !== "card" guard, matching what unmounting Gate3D used
              to do for them. */}
          <div className="hx-flat">
            {phase !== "card" && (
              <>
                {sig && !gl && (phase === "hold" || phase === "open" || phase === "rise") && (
                  <div className={`hx-sig is-sig-${sig}`} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                  </div>
                )}
                <div
                  className={`hx-summoner is-${draw.rarity}${phase === "open" || phase === "rise" ? " is-reacting" : ""}`}
                >
                  <InkyImage className="hx-summoner-img" src={mine.src} parts={mine.parts} />
                  {/* THE CAST. He does not merely stand there while a gate
                      appears around him: at the turn of the charge a ring
                      leaves him and becomes the gate. WuWa's Rover raises a
                      hand; this is that. */}
                  {(phase === "charge" || phase === "commit") && <span className="hx-cast" />}
                </div>
              </>
            )}

            {/* the near plane, IN FRONT of the gate — this is what sells a
                volume of water between the lens and the subject */}
            <div className="hx-fore">
              {showCaustics && (
                <div className="hx-caustics is-fore">
                  <div className="hx-caustic-b" />
                </div>
              )}
              {water && <Snow bucket={SNOW[2]} />}
            </div>

            {/* the colour does not merely fade in: it arrives on a front */}
            {phase === "commit" && <div className="hx-shock" />}
            {phase === "open" && <div className="hx-wave" />}
            {/* half the vent behind the prize and half in front: bubbles
                overtake it as it rises, which cannot be done with z-index
                inside one container because .hx-prize carries a filter and
                so forms its own stacking context */}
            {showBubbles && <Bubbles n={bub} half="back" />}
            {showBubbles && <Bubbles n={bub} half="front" />}
          </div>
        </div>
      )}

      {phase === "card" && (
        <div className={`hx-card${draw.copies > 0 ? " is-copy" : ""}`}>
          <span className="hx-tier">{look.label}</span>
          {/* For an epic or a legendary the payoff is HIM wearing it. A crown is
              a 257x184 cutout and a card showing it reads like a receipt; the
              character the child built, wearing the thing they just won, is
              this skin's answer to splash art and it needs no new asset. */}
          <div className="hx-art">
            {wornLook ? (
              <InkyImage className="hx-inky" src={wornLook.src} parts={wornLook.parts} />
            ) : (
              <Art k={draw.key} className="hx-thumb" />
            )}
          </div>
          <div className="hx-plate">
            <span className="hx-name">{prize.name}</span>
            {/* NEW where they put NEW; a copy gets a badge just as bright */}
            {potion ? null : draw.copies > 0 ? (
              <span className="hx-badge">Copy {draw.copies + 1}</span>
            ) : (
              <span className="hx-badge is-new">New</span>
            )}
          </div>
          <Stars rarity={draw.rarity} stamp={!calm} />
          {/* one line: what it is, or what the copy does */}
          <span className="hx-new">
            {potion
              ? prize.slot
              : draw.rebate > 0
                ? `${prize.slot} is already ${RANK_NAME[RANK_NAME.length - 1]} · +${draw.rebate} ✦`
                : draw.copies > 0
                  ? `Refines ${prize.slot}`
                  : prize.slot}
          </span>
          {!potion && draw.copies > 0 && draw.rebate === 0 && <Pips k={draw.key} />}
          {draw.guaranteed && <span className="hx-pity">Guaranteed</span>}
          {solo ? (
            <div className="hx-summary-actions">
              {/* a potion is not worn, so it is not offered */}
              {prize.wear && (
                <button
                  className="hx-done"
                  onClick={(e) => {
                    e.stopPropagation(); // the card sits inside the skip surface
                    const w = prize.wear;
                    if (!w) return;
                    tapLight();
                    if (w.slot === "colorway") setColorway(w.id);
                    else setPart(w.slot, w.id);
                    onDone();
                  }}
                >
                  Wear it now
                </button>
              )}
              <button className="hx-done" onClick={onDone}>
                Done
              </button>
            </div>
          ) : (
            <span className="hx-tap">Tap to continue</span>
          )}
        </div>
      )}
      {/* the cut: both games wash to white between the cinematic and the card.
          It hides the DOM swap, and it is the one beat of silence. A sibling of
          the card, not a child: the card's entrance animates a transform, which
          would make it the containing block and clip the wash to its box. */}
      {phase === "card" && !calm && <div className="hx-wash" aria-hidden="true" />}
      {phase !== "card" && !locked && <span className="hx-tap hx-tap-skip">Tap to skip</span>}
    </div>
  );
}

/**
 * The rank pips under a copy: the slot's three rungs, the one this copy just
 * reached lit up. Read from the store, which already holds the whole run, so
 * mid-run a pip can light a card early; it is right by the last card.
 */
function Pips({ k }: { k: string }) {
  const draws = useGacha((s) => s.draws);
  const unlocked = useGlimmers((s) => s.unlocked);
  const slot = slotOf(k);
  if (!slot) return null;
  const spares = sparesIn(slot, draws, unlocked);
  const rank = rankOf(spares);
  const up = rank > 0 && rankOf(spares - 1) < rank;
  return (
    <span className="hx-pips" aria-label={rank > 0 ? RANK_NAME[rank] : `${spares} of ${SPARE_AT[0]} spares`}>
      {SPARE_AT.map((need, i) => (
        <i key={need} className={`${spares >= need ? "is-on" : ""}${up && i === rank - 1 ? " is-up" : ""}`} />
      ))}
      <em>{rank > 0 ? RANK_NAME[rank] : `${spares}/${SPARE_AT[0]}`}</em>
    </span>
  );
}

/** The CSS opener, kept as the fallback for a device that cannot give us a GL
 *  context: the gate in the run's best colour with one mote per draw rising
 *  into it. The real one is Approach — five orbs through the ring. */
function Aura({ best, n }: { best: Rarity; n: number }) {
  return (
    <div className="hx-aura" style={{ ["--hx-color" as string]: LOOK[best].color }} aria-hidden="true">
      <Gate rings={LOOK[best].rings}>
        <div className="hx-motes">
          {Array.from({ length: n }, (_, i) => (
            <i key={i} className="hx-mote" style={{ ["--i"]: i, ["--x"]: `${(i - (n - 1) / 2) * 44}px` } as CSSProperties} />
          ))}
        </div>
      </Gate>
    </div>
  );
}



export function Run({
  draws,
  onClose,
  again,
}: {
  draws: Draw[];
  onClose: () => void;
  /** Draw ×5 again, straight from the grid (WuWa's "Convene Again") — or null
   *  when the purse cannot. */
  again: (() => void) | null;
}) {
  const many = draws.length > 1;
  const calm = reducedMotion();
  const [i, setI] = useState(0);
  const [aura, setAura] = useState(many && !calm);
  // The approach ends on a screen full of the best colour. Without this the
  // next frame is the reveal's dark water, which is a hard cut from full
  // saturation to black — the one place a cut is felt as a fault rather than
  // as an edit. The sheet carries that colour across the seam and dissolves.
  const [seam, setSeam] = useState(false);

  // DRAW ORDER, not best-last. Genshin plays a ten in the order it was drawn
  // and re-sorts only the grid: the surprise lives in the sequence. The best
  // of the batch still gets the full reveal — the first one at that tier — and
  // the water has already said what is coming. Never reordered in useHatchery:
  // the ledger was written before a frame rendered, so nothing here can touch
  // odds or pity.
  const best = useMemo(
    () => draws.reduce<Rarity>((r, d) => (RANK[d.rarity] > RANK[r] ? d.rarity : r), RARITIES[0]),
    [draws],
  );
  const hero = useMemo(() => draws.findIndex((d) => d.rarity === best), [draws, best]);

  useEffect(() => {
    if (!aura) return;
    impactMedium();
    const t = window.setTimeout(() => {
      setAura(false);
      setSeam(true);
      window.setTimeout(() => setSeam(false), SEAM_MS);
    }, APPROACH_MS);
    return () => window.clearTimeout(t);
  }, [aura]);

  if (aura) {
    // one colour per draw, BEST LAST — the run builds to it, and the ring
    // flares in each one as it passes. This is a display order over a ledger
    // that was already written, so it cannot touch odds or pity.
    const order = [...draws].sort((a, b) => RANK[a.rarity] - RANK[b.rarity]);
    return (
      <Approach
        colors={order.map((d) => LOOK[d.rarity].color)}
        best={LOOK[best].color}
        fallback={<Aura best={best} n={draws.length} />}
      />
    );
  }
  if (i >= draws.length) return <Summary draws={draws} onClose={onClose} again={again} />;

  return (
    <>
      <Reveal
        key={i}
        draw={draws[i]}
        brief={many && i !== hero}
        solo={!many}
        // a single draw ends on its own card — it never falls through to a
        // Summary, which would be one prize in a grid built for five
        onDone={() => (many ? setI(i + 1) : onClose())}
      />
      {seam && (
        <div className="hx-seam" style={{ ["--hx-color" as string]: LOOK[best].color }} aria-hidden="true" />
      )}
      {/* Load-bearing, not a nicety: without it a run is a trap — the only way
          out would be tapping through every reveal. */}
      {many && (
        <button
          className="hx-skipall"
          onClick={() => {
            notifySuccess();
            setI(draws.length);
          }}
        >
          Reveal all
        </button>
      )}
    </>
  );
}

/** Genshin's 2.2 order: by rarity, then within a tier new parts, potions,
 *  copies — "items converted" last. */
const kind = (d: Draw): number => (isBoost(d.key) ? 1 : d.copies > 0 ? 2 : 0);

/** What the run's potions add up to, one chip per kind. */
/** The summary chips. `tf` is the caller's, so the day counts read in its locale:
 * "3 short days" assembled in a template is a text node no dictionary key equals. */
function totals(draws: Draw[], tf: (t: string, p: Record<string, number>) => string): { label: string; n: number }[] {
  const by: Partial<Record<BoostKind, number>> = {};
  let rebate = 0;
  for (const d of draws) {
    const b = BOOSTS[d.key];
    if (b) by[b.kind] = (by[b.kind] ?? 0) + b.n;
    rebate += d.rebate;
  }
  const out: { label: string; n: number }[] = [];
  if (by.xp) out.push({ label: `+${by.xp} XP`, n: by.xp });
  if ((by.glim ?? 0) + rebate > 0) out.push({ label: `+${(by.glim ?? 0) + rebate} ✦`, n: (by.glim ?? 0) + rebate });
  if (by.short) out.push({ label: by.short === 1 ? "1 short day" : tf("{n} short days", { n: by.short }), n: by.short });
  if (by.rest) out.push({ label: by.rest === 1 ? "1 rest day" : tf("{n} rest days", { n: by.rest }), n: by.rest });
  return out;
}

export function Summary({
  draws,
  onClose,
  again,
}: {
  draws: Draw[];
  onClose: () => void;
  again: (() => void) | null;
}) {
  const tf = useTf();
  const setPart = useInkyLook((s) => s.setPart);
  const setColorway = useInkyLook((s) => s.setColorway);
  const wear = (key: string) => {
    const w = prizeOf(key).wear;
    if (!w) return;
    tapLight();
    if (w.slot === "colorway") setColorway(w.id);
    else setPart(w.slot, w.id);
  };
  // best first here — the run built to it, and the grid is for reading
  const best = [...draws].sort((a, b) => RANK[b.rarity] - RANK[a.rarity] || kind(a) - kind(b));
  const wearable = best.find((d) => prizeOf(d.key).wear);
  const chips = totals(draws, tf);
  const fresh = draws.filter((d) => !isBoost(d.key) && !(d.copies > 0)).length;
  return (
    <div className="hx-summary">
      <h2 className="hx-summary-title">What the water gave up</h2>
      <ul className="hx-grid" style={{ ["--hx-n" as string]: draws.length }}>
        {best.map((d, n) => {
          const prize = prizeOf(d.key);
          return (
            <li
              key={n}
              className={`hx-cell is-${d.rarity}`}
              style={{ ["--hx-color" as string]: LOOK[d.rarity].color, animationDelay: `${n * 90}ms` }}
            >
              <button onClick={() => wear(d.key)} disabled={!prize.wear} aria-label={prize.wear ? `Wear ${prize.name}` : prize.name}>
                <span className={`hx-cell-ribbon${!(d.copies > 0) && !isBoost(d.key) ? " is-new" : ""}`}>
                  {isBoost(d.key) ? "Potion" : !(d.copies > 0) ? "New" : d.rebate > 0 ? `+${d.rebate} ✦` : `Copy ${d.copies + 1}`}
                </span>
                <Art k={d.key} />
                <Stars rarity={d.rarity} />
                <span className="hx-cell-name">{prize.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <ul className="hx-summary-chips" aria-label="What the run paid">
        <li>{fresh} new</li>
        {chips.map((c) => (
          <li key={c.label}>{c.label}</li>
        ))}
      </ul>
      <div className="hx-summary-actions">
        {wearable && (
          <button className="hx-done" onClick={() => wear(wearable.key)}>
            Wear the best
          </button>
        )}
        {again && (
          <button className="hx-done is-again" onClick={again}>
            Draw ×{MULTI} again
          </button>
        )}
        <button className="hx-done" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}
