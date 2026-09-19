import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  CloseIcon,
  MetronomeIcon,
  MinusIcon,
  MuteIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
  TunerIcon,
} from "../../ui/icons.tsx";
import { usePitch } from "../../pitch/usePitch.ts";
import type { NoteReading } from "../../pitch/notes.ts";
import { nextDisplayReading } from "../../tuner/steady.ts";
import { useMetronome, type Level } from "../../metronome/useMetronome.ts";
import { subscribeSilent } from "../../audio/silentGate.ts";
import { canStore } from "../../state/canStore.ts";
import {
  PANEL_W,
  clampPos,
  defaultPos,
  loadPos,
  savePos,
  type Pos,
  type SheetToolId,
} from "./sheetToolPos.ts";
import { useTf } from "../../i18n.ts";

export type { SheetToolId };

/**
 * The tuner and the metronome, ON the sheet music.
 *
 * WHY THESE ARE NOT LINKS TO THE EXISTING SCREENS. Tuning and clicking are things you do
 * *while reading a page*, not instead of it: you check the A before the first note, you set a
 * tempo for the bar you keep fluffing, and then you carry on from the same spot. Sending the
 * player to `/tuner` or `/metronome` closes the reader, loses the page, loses the zoom, loses
 * whatever they were mid-way through annotating — and then makes them find their way back. So
 * the reader grows its own pair: two buttons in the top bar, each opening a small window that
 * floats OVER the page.
 *
 * WHY THEY MOVE. A fixed panel is a panel that is, sooner or later, sitting exactly on the
 * system you need to see. Rather than guess a corner that is always free (there isn't one — a
 * scan can be any shape, a score re-flows), the windows are draggable anywhere in the viewport
 * and remember where they were put, per tool, per device. Grab anywhere that isn't a control.
 *
 * WHY THEY LIVE HERE AND NOT IN `tuner/` / `metronome/`. This is reader chrome that REUSES the
 * two engines (`usePitch`, `useMetronome`) without touching either — the same relationship the
 * reader already has with the annotation and recording layers. Both readers render exactly this
 * module (`PdfReader` for a scan or PDF, `FullscreenScore` for an engraved MusicXML score, which
 * covers the per-page reader inside it), which is what stops a scan and a score growing two
 * different mini-tuners.
 *
 * DELIBERATELY SMALL. Neither window tries to be the full screen it stands in for: the tuner is
 * a note, a needle and the cents; the metronome is a tempo, a bar of beats and a start. Anything
 * that needs the real controls (accent patterns, click voices, subdivisions, the guided string-
 * by-string tune-up) is still a tap away on its own screen — this is the glanceable half.
 */

/** Which floating tools are up, and how to open/close them. Owned by the reader. */
export interface SheetTools {
  tuner: boolean;
  metronome: boolean;
  toggle: (id: SheetToolId) => void;
  close: (id: SheetToolId) => void;
}

/**
 * Reader-local open/closed state for the two windows.
 *
 * Deliberately NOT persisted: a reader that reopened with the metronome already clicking would
 * be a surprise noise in a quiet room. The *position* persists (below) because that's a
 * preference; being switched on is a live decision.
 */
export function useSheetTools(): SheetTools {
  const [open, setOpen] = useState<Record<SheetToolId, boolean>>({
    tuner: false,
    metronome: false,
  });
  const toggle = useCallback(
    (id: SheetToolId) => setOpen((o) => ({ ...o, [id]: !o[id] })),
    [],
  );
  const close = useCallback((id: SheetToolId) => setOpen((o) => ({ ...o, [id]: false })), []);
  return { tuner: open.tuner, metronome: open.metronome, toggle, close };
}

/**
 * The two top-bar buttons. Takes the reader's own `barBtnStyle` so they are the same object as
 * the ✎ / 🎙 / ⚙ beside them — pressed reads white-on-dark in both readers, and a padding tweak
 * to a reader's bar carries here for free.
 *
 * Narrower than the rest, though. The bar was already close to full on a phone (a scan with
 * bookmarks in it shows nine controls), and these two draw line icons rather than an emoji, so
 * they read perfectly well in 40px where a glyph would want 48. The bar itself can scroll if it
 * still runs out of room, so nothing here can push another control off the screen.
 */
export function SheetToolButtons({
  tools,
  btnStyle,
  onOpen,
}: {
  tools: SheetTools;
  btnStyle: (on: boolean) => CSSProperties;
  /**
   * Fired just before a tool opens, so the reader can stand down anything that would fight it.
   * The tuner holds the mic, and so does the 🎙 recorder — two concurrent mic sessions fight on
   * iOS (see `studio/useStudioPlayingMonitor`), so the reader closes the recordings panel here
   * and closes the tuner from its own 🎙.
   */
  onOpen?: (id: SheetToolId) => void;
}) {
  const style = (on: boolean): CSSProperties => ({ ...btnStyle(on), minWidth: 40, padding: 0 });
  const hit = (id: SheetToolId, on: boolean) => () => {
    if (!on) onOpen?.(id);
    tools.toggle(id);
  };
  return (
    <>
      <button
        aria-label={tools.tuner ? "Hide tuner" : "Tuner"}
        title="Tuner"
        aria-pressed={tools.tuner}
        style={style(tools.tuner)}
        onClick={hit("tuner", tools.tuner)}
      >
        <TunerIcon />
      </button>
      <button
        aria-label={tools.metronome ? "Hide metronome" : "Metronome"}
        title="Metronome"
        aria-pressed={tools.metronome}
        style={style(tools.metronome)}
        onClick={hit("metronome", tools.metronome)}
      >
        <MetronomeIcon />
      </button>
    </>
  );
}

/**
 * The floating windows themselves. Render LAST inside the reader's overlay so they sit over the
 * page, the chrome and the settings menu — and, being mounted by the reader, they close with it
 * (which is also what stops the mic and the click: both engines release on unmount).
 *
 * Unlike the bars, these are NOT faded out with the chrome. A tool you asked for is not chrome;
 * hiding it the moment you tap the page to go full-bleed would take the click away exactly when
 * you started playing. Each window's own ✕ is the way out.
 */
export function SheetToolWindows({ tools }: { tools: SheetTools }) {
  return (
    <>
      {tools.tuner && (
        <ToolWindow id="tuner" title="Tuner" icon={<TunerIcon />} onClose={() => tools.close("tuner")}>
          <MiniTuner />
        </ToolWindow>
      )}
      {tools.metronome && (
        <ToolWindow
          id="metronome"
          title="Metronome"
          icon={<MetronomeIcon />}
          onClose={() => tools.close("metronome")}
        >
          <MiniMetronome />
        </ToolWindow>
      )}
    </>
  );
}

// --- the floating window ------------------------------------------------------

/** Clamp against the viewport as it is right now — see `sheetToolPos` for the rules. */
const fit = (p: Pos, el: HTMLElement): Pos =>
  clampPos(p, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight);

/**
 * A small draggable card.
 *
 * The position is held in a ref and written straight to `style.left/top`, never through React
 * state: a drag would otherwise re-render the window (and, with the tuner inside it, its live
 * needle) on every pointer move. The committed position is saved on release.
 */
function ToolWindow({
  id,
  title,
  icon,
  onClose,
  children,
}: {
  id: SheetToolId;
  title: string;
  icon: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const tf = useTf();
  const ref = useRef<HTMLDivElement | null>(null);
  const posRef = useRef<Pos | null>(null);
  if (posRef.current === null) posRef.current = loadPos(id) ?? defaultPos(id, window.innerWidth);
  const dragRef = useRef<{ dx: number; dy: number; pointer: number } | null>(null);

  /** Re-apply the current position, clamped to the window as it is NOW. */
  const place = useCallback(() => {
    const el = ref.current;
    const p = posRef.current;
    if (!el || !p) return;
    const next = fit(p, el);
    posRef.current = next;
    el.style.left = `${next.x}px`;
    el.style.top = `${next.y}px`;
  }, []);

  // A phone that rotates (or a keyboard that resizes the viewport) can strand a window that was
  // parked against the far edge — re-clamp rather than leave half of it off screen.
  useEffect(() => {
    place();
    window.addEventListener("resize", place);
    window.addEventListener("orientationchange", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("orientationchange", place);
    };
  }, [place]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // Grab anywhere that isn't something you'd tap — so the whole card is a handle, not just
    // its title bar, which is what "move it out of the way" actually feels like on a phone.
    if ((e.target as HTMLElement).closest("button,input,select,textarea,a")) return;
    const p = posRef.current;
    if (!p) return;
    dragRef.current = { dx: e.clientX - p.x, dy: e.clientY - p.y, pointer: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    const el = ref.current;
    if (!d || d.pointer !== e.pointerId || !el) return;
    const next = fit({ x: e.clientX - d.dx, y: e.clientY - d.dy }, el);
    posRef.current = next;
    el.style.left = `${next.x}px`;
    el.style.top = `${next.y}px`;
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || d.pointer !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (posRef.current) savePos(id, posRef.current);
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      style={{ ...windowStyle, left: posRef.current.x, top: posRef.current.y }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      // The reader toggles its chrome on a tap of the page underneath; a tap in here is aimed
      // at the tool, so it must not also strip the bars away.
      onClick={(e) => e.stopPropagation()}
    >
      <div style={windowHeadStyle}>
        <span style={windowIconStyle} aria-hidden="true">
          {icon}
        </span>
        <span style={windowTitleStyle}>{title}</span>
        <button
          aria-label={tf("Close {tool}", { tool: title.toLowerCase() })}
          title="Close"
          style={windowCloseStyle}
          onClick={onClose}
        >
          <CloseIcon size={18} />
        </button>
      </div>
      {children}
    </div>
  );
}

// --- the tuner ----------------------------------------------------------------

/** ±5¢ in tune, ±15¢ close, else out — the full tuner's thresholds, and its colours. */
function tuneTint(cents: number): string {
  const a = Math.abs(cents);
  if (a <= 5) return GREEN;
  if (a <= 15) return AMBER;
  return RED;
}

/**
 * Note · needle · cents, and nothing else.
 *
 * The mic simply runs while the window is open, exactly as the tuner screen does — there is no
 * Start button to forget to press, and closing the window is the stop (`usePitch` releases on
 * unmount). Readings go through the tuner's own deadband so the needle holds still through the
 * few-cents wobble of a real sustain instead of twitching.
 */
function MiniTuner() {
  const { status, reading, a4, error, start } = usePitch();

  useEffect(() => {
    void start();
  }, [start]);

  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  const cents = shown ? Math.round(shown.cents) : 0;
  const tint = shown ? tuneTint(cents) : "rgba(255,255,255,.35)";
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));

  return (
    <div style={bodyStyle}>
      {error ? (
        <p style={hintStyle}>{error}</p>
      ) : (
        <>
          <div style={{ ...tunerNoteStyle, color: tint }}>
            {shown ? `${shown.name}${shown.octave}` : "–"}
          </div>
          <div style={needleStyle} aria-hidden="true">
            <span style={needleCenterStyle} />
            <span style={{ ...needleMarkStyle, left: `${needlePct}%`, background: tint }} />
          </div>
          <div style={footRowStyle}>
            <span style={monoStyle}>
              {shown
                ? `${cents > 0 ? "+" : ""}${cents}¢`
                : status === "running"
                  ? "play a note"
                  : "listening…"}
            </span>
            <span style={monoDimStyle}>A={a4}</span>
          </div>
        </>
      )}
    </div>
  );
}

// --- the metronome ------------------------------------------------------------

const MIN_BPM = 30;
const MAX_BPM = 300;
/**
 * The bars the mini metronome can count.
 *
 * `beats` is how many clicks a bar gets, `group` how often one of them is accented — so the
 * simple metres accent the downbeat alone while the compound ones (6/8, 12/8) accent the head of
 * each dotted-crotchet group, which is how you actually count them. The dial is always the CLICK
 * rate, so 2/2 and 2/4 sound alike on purpose: in both you count two to the bar, and only the
 * note you call a beat differs.
 */
type Signature = { id: string; beats: number; group: number };

const DEFAULT_SIG: Signature = { id: "4/4", beats: 4, group: 4 };

const SIGNATURES: Signature[] = [
  { id: "1/4", beats: 1, group: 1 },
  { id: "2/4", beats: 2, group: 2 },
  { id: "3/4", beats: 3, group: 3 },
  DEFAULT_SIG,
  { id: "5/4", beats: 5, group: 5 },
  { id: "6/4", beats: 6, group: 6 },
  { id: "7/4", beats: 7, group: 7 },
  { id: "8/4", beats: 8, group: 8 },
  { id: "9/4", beats: 9, group: 9 },
  { id: "2/2", beats: 2, group: 2 },
  { id: "3/8", beats: 3, group: 3 },
  { id: "6/8", beats: 6, group: 3 },
  { id: "12/8", beats: 12, group: 3 },
];

const sigById = (id: string): Signature => SIGNATURES.find((s) => s.id === id) ?? DEFAULT_SIG;

const clampBpm = (n: number): number => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(n)));

const numKey = (name: string): string => `tentacle.sheetTool.metronome.${name}`;

function loadNum(name: string, fallback: number, lo: number, hi: number): number {
  if (!canStore()) return fallback;
  try {
    const v = Number(localStorage.getItem(numKey(name)));
    return Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : fallback;
  } catch {
    return fallback;
  }
}

function saveNum(name: string, v: number): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(numKey(name), String(v));
  } catch {
    /* ignore */
  }
}

/**
 * The stored signature — falling back to the bar length this window used to persist as a bare
 * number, so a reader left counting 3 comes back as 3/4 rather than snapping to common time.
 */
function loadSig(): Signature {
  if (!canStore()) return DEFAULT_SIG;
  try {
    const stored = localStorage.getItem(numKey("sig"));
    const found = SIGNATURES.find((s) => s.id === stored);
    if (found) return found;
    return sigById(`${Number(localStorage.getItem(numKey("beats")))}/4`);
  } catch {
    return DEFAULT_SIG;
  }
}

function saveSig(id: string): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(numKey("sig"), id);
  } catch {
    /* ignore */
  }
}

/**
 * Tempo, a bar of beats, and start — the half of the metronome you reach for mid-page.
 *
 * The engine is the shared one (`useMetronome`), so this click is the same sample-accurate,
 * drift-free click the metronome screen plays; only the controls are trimmed. Tempo and bar
 * length persist, because "the tempo I've been working this passage at" outlives one sitting.
 *
 * NOTE ON iOS SILENT MODE. Unlike the metronome screen, this does NOT drop the app's audio
 * session to `.ambient` — the reader can be recording a take at the same time, and pulling the
 * session out from under a recording to make the ring switch work would be a bad trade. The
 * shared silent gate still mutes the click when the switch is on, so the behaviour matches; the
 * line below is there so a muted click reads as the switch rather than as a broken metronome.
 */
function MiniMetronome() {
  const [bpm, setBpm] = useState(() => loadNum("bpm", 100, MIN_BPM, MAX_BPM));
  const [sig, setSig] = useState<Signature>(loadSig);
  // Group heads accented, the rest normal — the mini window has no accent editor, and a pulse you
  // can hear is the one thing a bar of clicks is for.
  const accents = useMemo<Level[]>(
    () => Array.from({ length: sig.beats }, (_, i) => (i % sig.group === 0 ? 2 : 1)),
    [sig],
  );

  const { running, beat, start, stop } = useMetronome({
    bpm,
    beatsPerBar: sig.beats,
    subdivision: 1,
    sound: "click",
    accents,
  });

  useEffect(() => saveNum("bpm", bpm), [bpm]);
  useEffect(() => saveSig(sig.id), [sig]);

  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);

  // Press-and-hold on −/+ accelerates, so 100 → 152 is one gesture rather than 52 taps.
  const holdRef = useRef<number | null>(null);
  const endHold = useCallback(() => {
    if (holdRef.current !== null) {
      window.clearTimeout(holdRef.current);
      holdRef.current = null;
    }
  }, []);
  useEffect(() => endHold, [endHold]);

  const beginHold = (delta: number): void => {
    endHold();
    setBpm((v) => clampBpm(v + delta));
    let wait = 420;
    const tick = (): void => {
      setBpm((v) => clampBpm(v + delta));
      wait = Math.max(45, wait * 0.72);
      holdRef.current = window.setTimeout(tick, wait);
    };
    holdRef.current = window.setTimeout(tick, wait);
  };

  // Tap tempo: average the recent taps, restart the set after a pause — the metronome screen's.
  const tapsRef = useRef<number[]>([]);
  const tap = (): void => {
    const now = performance.now();
    const taps = tapsRef.current;
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      setBpm(clampBpm(60000 / (sum / (taps.length - 1))));
    }
  };

  return (
    <div style={bodyStyle}>
      <div style={dotRowStyle} aria-hidden="true">
        {accents.map((lvl, i) => (
          <span
            key={i}
            style={{
              ...dotStyle,
              width: lvl === 2 ? 9 : 7,
              height: lvl === 2 ? 9 : 7,
              background: beat === i ? "#fff" : "rgba(255,255,255,.22)",
            }}
          />
        ))}
      </div>

      <div style={bpmRowStyle}>
        <button
          aria-label="Slower"
          style={stepBtnStyle}
          onPointerDown={() => beginHold(-1)}
          onPointerUp={endHold}
          onPointerLeave={endHold}
          onPointerCancel={endHold}
        >
          <MinusIcon size={20} />
        </button>
        <span style={bpmNumStyle}>{bpm}</span>
        <button
          aria-label="Faster"
          style={stepBtnStyle}
          onPointerDown={() => beginHold(1)}
          onPointerUp={endHold}
          onPointerLeave={endHold}
          onPointerCancel={endHold}
        >
          <PlusIcon size={20} />
        </button>
      </div>

      <div style={metroRowStyle}>
        <button
          aria-label={running ? "Stop the metronome" : "Start the metronome"}
          style={playBtnStyle(running)}
          onClick={running ? stop : () => void start()}
        >
          {running ? <StopIcon size={20} /> : <PlayIcon size={20} />}
        </button>
        <select
          aria-label="Time signature"
          title="Time signature"
          style={sigSelectStyle}
          value={sig.id}
          onChange={(e) => setSig(sigById(e.target.value))}
        >
          {SIGNATURES.map((s) => (
            <option key={s.id} value={s.id} style={sigOptionStyle}>
              {s.id}
            </option>
          ))}
        </select>
        <button aria-label="Tap the tempo" style={pillBtnStyle} onClick={tap}>
          Tap
        </button>
      </div>

      {onSilent && (
        <p style={hintStyle}>
          <MuteIcon size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
          Phone on silent — flip the ring switch to hear it.
        </p>
      )}
    </div>
  );
}

// --- styles -------------------------------------------------------------------
// The reader's chrome is always dark (it sits over a lit page), so these take the DARK-scheme
// grade colours outright rather than the theme vars, the same way the bars hardcode #fff/#111.

const GREEN = "#56d99a";
const AMBER = "#f3b34a";
const RED = "#f0556a";

const windowStyle: CSSProperties = {
  position: "fixed",
  width: PANEL_W,
  // Over the reader's own chrome (1000–1004) so a window you dragged somewhere is never buried
  // by the settings menu; under the studio clock pill (1200), which speaks for the whole app.
  zIndex: 1150,
  display: "flex",
  flexDirection: "column",
  borderRadius: 16,
  // The settings menu's card, so the reader has one floating-surface material.
  background: "rgba(24,24,26,.96)",
  color: "#fff",
  boxShadow: "0 12px 40px rgba(0,0,0,.5)",
  // The card is a drag handle; without this a touch-drag would try to scroll the page behind it.
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
};

const windowHeadStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "6px 6px 6px 10px",
  borderBottom: "1px solid rgba(255,255,255,.1)",
};

const windowIconStyle: CSSProperties = {
  display: "flex",
  transform: "scale(.62)",
  transformOrigin: "left center",
  width: 15,
  color: "rgba(255,255,255,.6)",
  flex: "0 0 auto",
};

const windowTitleStyle: CSSProperties = {
  flex: "1 1 auto",
  fontSize: "0.75rem",
  letterSpacing: ".02em",
  color: "rgba(255,255,255,.72)",
};

const windowCloseStyle: CSSProperties = {
  width: 30,
  height: 30,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "transparent",
  color: "rgba(255,255,255,.75)",
  fontSize: 14, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
};

const bodyStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "10px 12px 12px",
};

const hintStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.6875rem",
  lineHeight: 1.35,
  color: "rgba(255,255,255,.62)",
};

const monoStyle: CSSProperties = {
  fontFamily: "var(--font-mono, ui-monospace, monospace)",
  fontVariantNumeric: "tabular-nums",
  fontSize: "0.75rem",
  color: "rgba(255,255,255,.82)",
};

const monoDimStyle: CSSProperties = { ...monoStyle, color: "rgba(255,255,255,.45)" };

const footRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 8,
};

// --- tuner ---

const tunerNoteStyle: CSSProperties = {
  textAlign: "center",
  fontSize: "2.125rem",
  fontWeight: 700,
  lineHeight: 1.05,
  fontVariantNumeric: "tabular-nums",
  transition: "color 160ms",
};

const needleStyle: CSSProperties = {
  position: "relative",
  height: 14,
  borderRadius: 999,
  background: "rgba(255,255,255,.1)",
  overflow: "hidden",
};

const needleCenterStyle: CSSProperties = {
  position: "absolute",
  left: "50%",
  top: 3,
  bottom: 3,
  width: 2,
  marginLeft: -1,
  borderRadius: 1,
  background: "rgba(255,255,255,.35)",
};

const needleMarkStyle: CSSProperties = {
  position: "absolute",
  top: 2,
  bottom: 2,
  width: 6,
  marginLeft: -3,
  borderRadius: 999,
  transition: "left 140ms ease-out, background 140ms",
};

// --- metronome ---

const dotRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
  minHeight: 12,
};

const dotStyle: CSSProperties = {
  display: "block",
  borderRadius: 999,
  transition: "background 90ms linear",
};

const bpmRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 6,
};

const bpmNumStyle: CSSProperties = {
  flex: "1 1 auto",
  textAlign: "center",
  fontFamily: "var(--font-mono, ui-monospace, monospace)",
  fontVariantNumeric: "tabular-nums",
  fontSize: "1.875rem",
  fontWeight: 700,
  lineHeight: 1,
};

const stepBtnStyle: CSSProperties = {
  width: 38,
  height: 34,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  border: "none",
  background: "rgba(255,255,255,.12)",
  color: "#fff",
  fontSize: 19, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
};

const metroRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
};

const playBtnStyle = (on: boolean): CSSProperties => ({
  width: 44,
  height: 34,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  border: "none",
  background: on ? "#fff" : "rgba(255,255,255,.12)",
  color: on ? "#111" : "#fff",
  fontSize: 14, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

/** The signature picker sits in the pill row, so it wears the pill's clothes minus the arrow. */
const sigSelectStyle: CSSProperties = {
  flex: "1 1 0",
  height: 34,
  padding: 0,
  borderRadius: 10,
  border: "none",
  background: "rgba(255,255,255,.12)",
  color: "#fff",
  fontFamily: "inherit",
  fontSize: 16, // px on purpose: 16px keeps iOS from zooming the page on focus (a select is a form control too)
  lineHeight: 1,
  textAlign: "center",
  textAlignLast: "center",
  appearance: "none",
  WebkitAppearance: "none",
  cursor: "pointer",
};

// A dropdown on a desktop browser draws its own list, which would otherwise be white-on-white.
const sigOptionStyle: CSSProperties = { background: "#1b1b1f", color: "#fff" };

const pillBtnStyle: CSSProperties = {
  flex: "1 1 0",
  height: 34,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  border: "none",
  background: "rgba(255,255,255,.12)",
  color: "#fff",
  fontFamily: "inherit",
  fontSize: "0.8125rem",
  lineHeight: 1,
  cursor: "pointer",
};
