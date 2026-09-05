/**
 * The preview panel — a floating, draggable set of sliders that dial the stats
 * every skin draws from, so the whole of The Deep can be seen without
 * practising for three hundred hours.
 *
 * It DRAGS because the thing you are inspecting is behind it: Inky, the water,
 * the den's light. A fixed panel would cover exactly what it changes.
 *
 * Testing only, and it says so. Turn it on in Settings; nothing here writes
 * practice data, and closing it puts the real record straight back.
 *
 * Two independent switches sit at the top — Record and Purse — and a dial is
 * only shown while the switch that gives it teeth is on, so nothing in the
 * panel is ever a control that does nothing.
 *
 * It reaches into the Deep's draw log for ONE thing: the debt older builds ran
 * up here. The panel is already the Deep's testing console — GLIMMER_STOPS
 * exists for no other screen — so the undo for what it did belongs beside the
 * dial that did it, not buried in the skin.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GLIMMER_STOPS,
  HOUR_STOPS,
  STREAK_STOPS,
  TODAY_STOPS,
  stopIndex,
  usePreviewStats,
} from "../state/usePreviewStats.ts";
import { dialDebt, useGacha } from "../skins/deep/gacha.ts";
import { tapLight } from "./haptics.ts";

const POS_KEY = "tentacle.preview.pos";

function loadPos(): { x: number; y: number } {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return { x: p.x, y: p.y };
    }
  } catch {
    /* default below */
  }
  return { x: 12, y: 96 };
}

function hours(h: number): string {
  if (h === 0) return "0h";
  if (h < 1) return `${Math.round(h * 60)}m`;
  return `${h}h`;
}

/**
 * The exact-amount box. It keeps its own draft while you type, because a
 * controlled field fed straight from a clamped store rewrites what you have
 * half-typed — clear it to type "350" and the store says 0, which lands as
 * "0350". The draft is dropped on blur, so what you are left looking at is
 * always what is actually held.
 */
function ExactField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="pv-num"
      type="number"
      inputMode="numeric"
      min={0}
      step={5}
      aria-label={label}
      value={draft ?? String(value)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const n = Number(raw);
        if (raw !== "" && Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/** One labelled slider that moves over a table of meaningful stops — plus, for
 *  the purse, a box to type the amount straight in. */
function Dial({
  label,
  stops,
  value,
  format,
  onChange,
  exact,
}: {
  label: string;
  stops: number[];
  value: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  exact?: boolean;
}) {
  const i = stopIndex(stops, value);
  return (
    <label className="pv-dial">
      <span className="pv-dial-top">
        <span className="pv-dial-label">{label}</span>
        {exact ? (
          <ExactField label={`${label} — exact amount`} value={value} onChange={onChange} />
        ) : (
          <span className="pv-dial-value">{format(stops[i])}</span>
        )}
      </span>
      <input
        type="range"
        min={0}
        max={stops.length - 1}
        step={1}
        value={i}
        aria-label={label}
        onChange={(e) => onChange(stops[Number(e.target.value)])}
      />
    </label>
  );
}

export function PreviewPanel() {
  const p = usePreviewStats();
  // What the dial's own era still says it charged — zero for anyone who never
  // drew under an older build, and zero again once it has been cleared.
  const debt = dialDebt(useGacha((s) => s.draws));
  const [pos, setPos] = useState(loadPos);
  const [folded, setFolded] = useState(false);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);

  // keep it on screen when the device rotates
  useEffect(() => {
    const clamp = () => {
      const el = panel.current;
      if (!el) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setPos((q) => ({
        x: Math.min(Math.max(8, q.x), Math.max(8, window.innerWidth - w - 8)),
        y: Math.min(Math.max(8, q.y), Math.max(8, window.innerHeight - h - 8)),
      }));
    };
    clamp();
    window.addEventListener("resize", clamp);
    window.addEventListener("orientationchange", clamp);
    return () => {
      window.removeEventListener("resize", clamp);
      window.removeEventListener("orientationchange", clamp);
    };
  }, [folded]);

  useEffect(() => {
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(pos));
    } catch {
      /* position is a nicety */
    }
  }, [pos]);

  // either switch puts the panel up: it is the only place the dials live
  if (!p.on && !p.walletOn) return null;

  return createPortal(
    <div
      ref={panel}
      className={["pv", folded ? "is-folded" : ""].join(" ")}
      style={{ left: pos.x, top: pos.y }}
      role="dialog"
      aria-label="Preview stats (testing)"
    >
      <div
        className="pv-grip"
        onPointerDown={(e) => {
          const r = panel.current!.getBoundingClientRect();
          drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !panel.current) return;
          const w = panel.current.offsetWidth;
          const h = panel.current.offsetHeight;
          setPos({
            x: Math.min(Math.max(8, e.clientX - d.dx), Math.max(8, window.innerWidth - w - 8)),
            y: Math.min(Math.max(8, e.clientY - d.dy), Math.max(8, window.innerHeight - h - 8)),
          });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <span className="pv-title">Preview · testing</span>
        <button
          className="pv-btn"
          onClick={() => {
            tapLight();
            setFolded((f) => !f);
          }}
          aria-label={folded ? "Show the sliders" : "Fold the panel away"}
        >
          {folded ? "▸" : "▾"}
        </button>
      </div>

      {!folded && (
        <div className="pv-body">
          <div className="pv-row" role="group" aria-label="What is being faked">
            <button
              className={["pv-chip", p.on ? "is-on" : ""].join(" ")}
              aria-pressed={p.on}
              onClick={() => {
                tapLight();
                p.set({ on: !p.on });
              }}
            >
              Record
            </button>
            <button
              className={["pv-chip", p.walletOn ? "is-on" : ""].join(" ")}
              aria-pressed={p.walletOn}
              onClick={() => {
                tapLight();
                p.set({ walletOn: !p.walletOn });
              }}
            >
              Purse
            </button>
          </div>

          {p.on && (
            <>
              <Dial
                label="Lifetime"
                stops={HOUR_STOPS}
                value={p.hours}
                format={hours}
                onChange={(hours) => p.set({ hours })}
              />
              <Dial
                label="Streak"
                stops={STREAK_STOPS}
                value={p.streak}
                format={(v) => `${v}d`}
                onChange={(streak) => p.set({ streak })}
              />
              <Dial
                label="Today"
                stops={TODAY_STOPS}
                value={p.todayMin}
                format={(v) => `${v}m`}
                onChange={(todayMin) => p.set({ todayMin })}
              />
            </>
          )}
          {p.walletOn && (
            <Dial
              label="Glimmers"
              stops={GLIMMER_STOPS}
              value={p.glimmers}
              format={(v) => `✦${v}`}
              onChange={(glimmers) => p.set({ glimmers })}
              exact
            />
          )}
          {debt > 0 && (
            <div className="pv-row">
              <button
                className="pv-btn wide"
                onClick={() => {
                  tapLight();
                  useGacha.getState().forgive();
                }}
              >
                Clear draw debt ✦{debt}
              </button>
            </div>
          )}
          <div className="pv-row">
            <button className="pv-btn wide" onClick={() => p.reset()}>
              Reset
            </button>
            <button
              className="pv-btn wide"
              onClick={() => {
                tapLight();
                p.set({ on: false, walletOn: false });
              }}
            >
              Use real stats
            </button>
          </div>
          <p className="pv-note">
            {p.walletOn
              ? "The dials write no practice data. The purse is the amount set here; a draw takes its price off it and is billed to no one else."
              : "Display only — no practice data is written."}
          </p>
          {debt > 0 && (
            <p className="pv-note">
              Older builds billed a dialled draw to the real purse. That debt outlives the dial, so the purse
              reads zero however much you practise — clearing it keeps every part and empties the receipts.
            </p>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
