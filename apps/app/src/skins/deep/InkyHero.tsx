/**
 * Inky — Ken's own toy renders, made to live and made yours.
 *
 *   idle   a slow swim, and he blinks so he never sits there staring
 *   poke   tap him and he answers with one of five swims — a lap, two circles,
 *          a somersault, a jet, a shimmy — drawn at random, trailing notes
 *   grow   when practice has earned him a size he has not been shown, he wears
 *          a cue and the next poke spends it: he gathers, bursts, and comes
 *          back BIGGER. The one gesture that changes him — see useInkyGrowth
 *
 * He faces you, always. There is no turnaround: cross-fading two stills of a
 * FACE draws two faces at once, and no amount of extra frames fixes that — a
 * real turn needs real geometry, which is a later job. So every gesture here is
 * something a body can do while facing you.
 *
 * Tapping HIM is playing with him; tapping the water around him opens the den.
 *
 * Data contract unchanged: hours → size, today's minutes → glow, streak →
 * bioluminescence. Scores never reach here. The one wrinkle is WHEN size
 * lands: hours earn it, a poke shows it (deepState.grownTo).
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { HeroProps } from "../index.ts";
import { impactMedium, notifySuccess, tapLight } from "../../ui/haptics.ts";
import { freckleCount, glowCharge, inkyStage, isResting } from "./inkyStages.ts";
import { useDeepState, useInkyGrowth } from "./deepState.ts";
import { EYE_BOXES, colorway, useInkyLook } from "./useInkyLook.ts";
import {
  eyeBoxes,
  faceLayers,
  facelessBase,
  isCustomised,
  type Face,
  type PartLayer,
} from "./parts.ts";
import {
  NOTE_MS,
  CHEER_MOVE,
  GROW_MOVE,
  POKE_MOVES,
  nextPokeMove,
  pushBurst,
  type NoteBurst,
} from "./pokeMoves.ts";
import eggShell from "./img/egg.webp";

/** Past this much travel the gesture was a scroll or a drag across him, not a
 *  poke — matches the slop the readers use to tell a tap from a swipe. */
const TAP_SLOP = 10;

/** Notes he lets off when poked — a practice app's bubbles. */
const NOTES = ["♪", "♫", "♩", "♬", "♪"];

/** One part of a built face, placed on the same canvas as the base render. */
function Part({ layer }: { layer: PartLayer }) {
  // squashY flattens art drawn on a taller head than his; the origin sits on
  // the anchor so the seat (or centre) holds still while the art compresses
  const squash = layer.squashY ? ` scaleY(${layer.squashY})` : "";
  const bottom = layer.anchor === "bottom";
  return (
    <img
      className="inky-part"
      src={layer.src}
      alt=""
      draggable={false}
      style={{
        left: `${layer.x * 100}%`,
        top: `${layer.y * 100}%`,
        width: `${layer.w * 100}%`,
        // a hat hangs off its lower edge so it sits ON the dome whatever its height
        transform: (bottom ? "translate(-50%, -100%)" : "translate(-50%, -50%)") + squash,
        transformOrigin: bottom ? "50% 100%" : "50% 50%",
      }}
    />
  );
}

/**
 * The character. Untouched, that is his own photograph — a better picture than
 * any rebuild of it, and it is what makes every colourway work. Once the
 * player changes a feature he is assembled instead: blank base plus parts.
 */
export function InkyImage({
  src,
  className = "",
  style,
  parts,
  children,
}: {
  src: string;
  className?: string;
  style?: CSSProperties;
  /** Face layers to draw over the base; `src` should be the blank render. */
  parts?: PartLayer[];
  /** Anything that has to sit on his canvas — his lids, a hit target. His box
   *  is the positioning frame the eye fractions are measured against, so an
   *  overlay only lands right from in here. */
  children?: ReactNode;
}) {
  return (
    <span className={["inky-img", className].join(" ")} style={style}>
      <img src={src} alt="" draggable={false} />
      {parts?.map((l) => (
        <Part key={l.key} layer={l} />
      ))}
      {children}
    </span>
  );
}

export interface InkyLook {
  src: string;
  parts?: PartLayer[];
  /** Where his eyes are, so the blink lands on them. */
  eyes: { x: number; y: number; w: number; h: number }[] | null;
  lid: [string, string];
}

/**
 * What to draw ANY look with: his photograph, or his built face.
 *
 * Takes the look rather than reading the store, so the customize sheet can
 * draw a part you have not bought — a try-on has to render before it is
 * anybody's (see InkyCustomize).
 *
 * `forceBuilt` assembles him even for an untouched look. The two are the same
 * picture — his own parts are cut out of the render — but swapping between
 * them still swaps the base image and remounts every layer, and the size
 * dial's sticky 100% crosses that line twice in a single drag.
 */
export function looksFor(face: Face, colorwayId: string, forceBuilt = false): InkyLook {
  const way = colorway(colorwayId);
  if (!isCustomised(face) && !forceBuilt) {
    return { src: way.sprite, eyes: EYE_BOXES, lid: way.lid };
  }
  // his own body with the face erased, so the colour survives being customised;
  // a built face puts the eyes where WE put them, so the blink follows those
  return { src: facelessBase(way.id), parts: faceLayers(face), eyes: eyeBoxes(face), lid: way.lid };
}

/** What to draw him with right now, as the app has him. */
export function useInkyLooks(): InkyLook {
  return looksFor(
    useInkyLook((s) => s.face),
    useInkyLook((s) => s.colorway),
  );
}

/**
 * Idle life, on whatever screen he is standing on.
 *
 * A face that never moves reads as a mask, so he blinks every few seconds —
 * the one thing that keeps a still render from feeling like one. The returned
 * counter goes up once per blink; drawing the lids under `key={counter}` is
 * what replays the animation, since it runs `1 both` and would otherwise only
 * ever play once.
 *
 * The interval walks rather than repeats: a fixed one is a metronome, and a
 * blinking metronome is its own kind of uncanny.
 */
export function useBlink(enabled = true): number {
  const [blink, setBlink] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const idle: number[] = [];
    const schedule = (n: number) => {
      if (!live) return;
      idle.push(
        window.setTimeout(
          () => {
            if (!live) return;
            setBlink((b) => b + 1);
            schedule(n + 1);
          },
          3200 + ((n * 1700) % 4200),
        ),
      );
    };
    schedule(0);
    return () => {
      live = false;
      idle.forEach(window.clearTimeout);
    };
  }, [enabled]);
  return blink;
}

/**
 * His lids, drawn onto his own eyes — measured off the photograph, or placed
 * by us on a built face. Nothing at all until he has blinked once, so a render
 * that has just mounted is a render of open eyes.
 *
 * Must be drawn INSIDE his square canvas: the eye boxes are fractions of it.
 */
export function InkyBlink({ look, blink }: { look: InkyLook; blink: number }) {
  if (!look.eyes || blink <= 0) return null;
  return (
    <span className="inky-face" key={`b${blink}`} aria-hidden="true">
      {look.eyes.map((eye, i) => (
        <span
          key={i}
          className="inky-lid"
          style={{
            left: `${(eye.x - eye.w / 2) * 100}%`,
            top: `${(eye.y - eye.h / 2) * 100}%`,
            width: `${eye.w * 100}%`,
            height: `${eye.h * 100}%`,
            background: `linear-gradient(180deg, ${look.lid[0]}, ${look.lid[1]})`,
          }}
        />
      ))}
    </span>
  );
}

/**
 * What counts as poking him, wherever he is standing.
 *
 * The poke rides pointerup, NOT click: a real thumb drifts a few pixels, and
 * iOS reads that as the start of a scroll and swallows the click entirely — so
 * a click-driven poke simply never fires on a phone. pointerup still arrives; a
 * gesture that truly becomes a scroll gets pointercancel instead, which is
 * exactly when we don't want a poke.
 *
 * Keyboards send neither, so a focusable target wants `onKeyDown` as well.
 */
export function usePokeGesture(onPoke: () => void) {
  const down = useRef<{ x: number; y: number } | null>(null);
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      down.current = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: ReactPointerEvent) => {
      const from = down.current;
      down.current = null;
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_SLOP) return;
      onPoke();
    },
    onPointerCancel: () => {
      down.current = null;
    },
  };
}

export function InkySprite({
  stats,
  className = "",
  interactive = false,
  onSea,
  onTap,
  cheer = false,
  arriving = false,
}: {
  stats: HeroProps["stats"];
  className?: string;
  /** Answer pokes (the home hero does; cameos don't). */
  interactive?: boolean;
  /** Tapping the open water around him. */
  onSea?: () => void;
  /**
   * Tapping HIM. When given, this replaces the poke entirely: he does not swim,
   * he opens something. The home screen uses it so that touching the octopus —
   * the most obvious thing on the screen — goes to Your Inky instead of playing
   * a gesture and going nowhere.
   */
  onTap?: () => void;
  /** The player just finished a graded run — celebrate it once, unprompted. */
  cheer?: boolean;
  /** The egg is being handed over right now — it sinks in and settles. */
  arriving?: boolean;
}) {
  const stage = inkyStage(stats);
  const resting = isResting(stats);
  const look = useInkyLooks();
  const [poke, setPoke] = useState(0);
  const [swimming, setSwimming] = useState(false);
  // which of the five he is doing right now; -1 until he has been poked once
  const [move, setMove] = useState(-1);
  // the run celebration, distinct from the poke pool — see CHEER_MOVE
  const [cheering, setCheering] = useState(false);
  // How big he is versus how big he has earned. Every render site reads the
  // WITNESSED size, so a cameo elsewhere can't spoil a growth the home screen
  // is still holding for him.
  const growth = useInkyGrowth(stats);
  // The reveal, mid-flight: his old size as a fraction of his new one. The new
  // size is applied the instant the poke lands (so nothing can strand him
  // half-grown), and this is what the animation starts him at and inflates
  // away — a scale, so no layout moves while he is growing.
  const [growFrom, setGrowFrom] = useState(0);
  const growing = growFrom > 0;
  // A growth is only ever offered where he can actually be played with, and
  // never over an egg or mid-arrival: the cue is an invitation to poke, so it
  // must not appear anywhere a poke does nothing.
  const growthDue = interactive && !arriving && stage !== "egg" ? growth.dueNotch : null;
  // he blinks while he is standing there — never mid-gesture, and never as an egg
  const blink = useBlink(interactive && !swimming && stage !== "egg");
  // every poke's notes, each living out its own drift
  const [notes, setNotes] = useState<NoteBurst[]>([]);
  const timers = useRef<number[]>([]);
  // notes retire on their own clock: the swim timers get cleared by the next
  // poke, and a cleared retirement would leave that set hanging in the water
  const noteTimers = useRef<number[]>([]);
  const noteId = useRef(0);
  const pokedAt = useRef(0);

  useEffect(
    () => () => {
      timers.current.forEach(window.clearTimeout);
      noteTimers.current.forEach(window.clearTimeout);
    },
    [],
  );

  // He heard that. `cheer` is the home screen saying a graded run just finished
  // — the celebration plays once on arrival, notes and all. The beat before it
  // starts is what makes it read as a response instead of an autoplay loop.
  useEffect(() => {
    if (!cheer || !interactive || stage === "egg") return;
    const start = window.setTimeout(() => {
      const id = (noteId.current += 1);
      setNotes((b) => pushBurst(b, id));
      const retire = window.setTimeout(() => {
        noteTimers.current = noteTimers.current.filter((t) => t !== retire);
        setNotes((b) => b.filter((n) => n.id !== id));
      }, NOTE_MS);
      noteTimers.current.push(retire);
      setCheering(true);
      setSwimming(true);
      timers.current.push(
        window.setTimeout(() => {
          setSwimming(false);
          setCheering(false);
        }, CHEER_MOVE.ms),
      );
    }, 450);
    timers.current.push(start);
    // cheer/stage are fixed for the life of a home visit, so this runs once
  }, [cheer, interactive, stage]);

  const onPoke = () => {
    // Given somewhere to go, touching him goes there — no swim, no notes. The
    // gesture is still the poke's (pointerup, drift-tolerant), because that is
    // what a thumb on a moving sprite actually produces.
    //
    // EXCEPT when a growth is waiting. The cue over his head is an invitation
    // to touch him and watch him grow, and it is only ever spent on the poke
    // path below — so going straight to onTap left the "!" hanging over him for
    // ever, since nothing could ever witness the growth. A due growth takes
    // this tap; the next one goes where it was going.
    if (onTap && !(growthDue != null && !growing)) {
      tapLight();
      onTap();
      return;
    }
    if (!interactive) return;
    // the egg is still settling into the water — let it land first
    if (arriving) return;
    pokedAt.current = Date.now();
    impactMedium();
    setPoke((n) => n + 1);
    // this poke's notes join the ones still rising — poke him twice as fast and
    // there are twice as many in the water
    const id = (noteId.current += 1);
    setNotes((b) => pushBurst(b, id));
    const retire = window.setTimeout(() => {
      noteTimers.current = noteTimers.current.filter((t) => t !== retire);
      setNotes((b) => b.filter((n) => n.id !== id));
    }, NOTE_MS);
    noteTimers.current.push(retire);
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    // a poke mid-celebration takes over — the timers above are already dead
    setCheering(false);
    if (stage === "egg") return;
    // A growth is waiting: this poke spends it, and nothing else happens. The
    // ledger is stamped NOW rather than at the end of the animation — leaving
    // the screen mid-reveal must not owe it to him all over again, and a second
    // poke on the way through has to find him already grown.
    if (growthDue != null && !growing) {
      setGrowFrom(growth.scale / growth.earnedScale);
      useDeepState.getState().witnessGrowth(growthDue);
      setSwimming(true);
      // the payoff lands with the burst, not with the gather before it
      timers.current.push(window.setTimeout(() => notifySuccess(), 900));
      timers.current.push(
        window.setTimeout(() => {
          setSwimming(false);
          setGrowFrom(0);
        }, GROW_MOVE.ms),
      );
      return;
    }
    // a different gesture each time — and never the one he just did
    const next = nextPokeMove(move);
    setMove(next);
    // restart cleanly if he is poked again mid-swim
    setSwimming(true);
    timers.current.push(window.setTimeout(() => setSwimming(false), POKE_MOVES[next].ms));
  };
  const pokeGesture = usePokeGesture(onPoke);

  const doing = growing ? GROW_MOVE : cheering ? CHEER_MOVE : (POKE_MOVES[move] ?? POKE_MOVES[0]);
  const style: CSSProperties = {
    // the size he has been SHOWN — which, once a reveal starts, is already the
    // new one; the animation is what makes it look like it happened
    ["--inky-scale" as string]: growth.scale,
    ["--inky-grow-from" as string]: growFrom || 1,
    ["--inky-glow" as string]: glowCharge(stats),
    // the streak, as bioluminescence rather than painted-on freckles
    ["--inky-lume" as string]: freckleCount(stats) / 14,
    // each gesture has its own length; the class only holds while it runs
    ["--inky-swim-ms" as string]: `${doing.ms}ms`,
  };

  return (
    <div
      className={[
        "inky",
        `inky-${stage}`,
        resting ? "is-resting" : "",
        arriving ? "is-arriving" : "",
        interactive ? "is-interactive" : "",
        growthDue != null && !growing ? "is-growth-due" : "",
        swimming ? "is-swimming" : "",
        swimming ? `poke-${doing.id}` : "",
        // a tall hat needs headroom, so he gives a little back
        look.parts?.some((l) => l.key === "hat") ? "has-hat" : "",
        className,
      ].join(" ")}
      style={style}
      // the water around him opens the den — but never as the tail of a poke,
      // whose click can land here if he has already darted out from under the
      // finger
      onClick={() => {
        if (arriving) return;
        if (Date.now() - pokedAt.current < 500) return;
        onSea?.();
      }}
    >
      {stage === "egg" && (
        <>
          {/* the water it displaces as it lands — behind the shell, so the ring
              opens around the egg rather than glowing through it */}
          {arriving && <span className="inky-egg-land" aria-hidden="true" />}
          <img className="inky-egg" src={eggShell} alt="" aria-hidden="true" />
        </>
      )}
      {/* The light he lets go of when he comes out the other side bigger.
          BEFORE him in the DOM, and with no z-index of its own, so it paints
          behind him: drawn over the top it just tints an opaque black octopus
          teal, which reads as a rendering fault rather than as a burst. */}
      {growing && <span className="inky-burst" aria-hidden="true" />}
      <span
        className="inky-swim"
        // remounting restarts the swim, so a second poke replays it from the top
        key={swimming ? `s${poke}` : "idle"}
        // pointerup, not click — see usePokeGesture
        {...pokeGesture}
        // touching HIM is playing with him — it never opens the den
        onClick={(e) => e.stopPropagation()}
      >
        <InkyImage className="inky-sprite" src={look.src} parts={look.parts} />
        {/* he blinks — the lids sit on his own eyes, measured or placed */}
        {!swimming && <InkyBlink look={look} blink={blink} />}
      </span>
      {/* THE HEADS-UP. Practice has earned him a size he has not been shown, and
          this is the whole announcement: a mark over his head that says come
          and see. Deliberately a cue and not a popup — nothing is interrupted,
          nothing has to be dismissed, and it waits as long as it takes. */}
      {growthDue != null && !growing && (
        <button
          type="button"
          className="inky-cue"
          aria-label="Inky has grown — poke him"
          // The badge is the thing the finger goes for, and it floats over open
          // water: left inert it would fall through to the sea and open the den
          // instead — the cue pointing at the one gesture it does not perform.
          // Same pointerup rule as his body, and a keyboard path, which the
          // sprite itself has never had.
          {...pokeGesture}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            onPoke();
          }}
        >
          <i aria-hidden="true">!</i>
        </button>
      )}
      {notes.map((burst) => (
        <span
          className="inky-notes"
          key={`n${burst.id}`}
          aria-hidden="true"
          style={{
            ["--note-x" as string]: `${burst.x}px`,
            ["--note-size" as string]: burst.scale,
          }}
        >
          {NOTES.map((_, i) => (
            // the glyphs step round with each poke, so no two sets in the water
            // spell the same thing
            <i key={i}>{NOTES[(i + burst.id) % NOTES.length]}</i>
          ))}
        </span>
      ))}
      <span className="inky-floor" aria-hidden="true" />
    </div>
  );
}

export function InkyHero({
  stats,
  onSea,
  onTap,
  cheer,
  arrive,
}: HeroProps & { onSea?: () => void; onTap?: () => void }) {
  return (
    <InkySprite
      stats={stats}
      className="inky-hero"
      interactive
      onSea={onSea}
      onTap={onTap}
      cheer={cheer}
      arriving={arrive}
    />
  );
}
