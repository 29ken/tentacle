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

/** One labelled slider that moves over a table of meaningful stops. */
function Dial({
  label,
  stops,
  value,
  format,
  onChange,
}: {
  label: string;
  stops: number[];
  value: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const i = stopIndex(stops, value);
  return (
    <label className="pv-dial">
      <span className="pv-dial-top">
        <span className="pv-dial-label">{label}</span>
        <span className="pv-dial-value">{format(stops[i])}</span>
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

  if (!p.on) return null;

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
          <Dial
            label="Glimmers"
            stops={GLIMMER_STOPS}
            value={p.glimmers}
            format={(v) => `✦${v}`}
            onChange={(glimmers) => p.set({ glimmers })}
          />
          <div className="pv-row">
            <button className="pv-btn wide" onClick={() => p.reset()}>
              Reset
            </button>
            <button
              className="pv-btn wide"
              onClick={() => {
                tapLight();
                p.set({ on: false });
              }}
            >
              Use real stats
            </button>
          </div>
          <p className="pv-note">Display only — no practice data is written.</p>
        </div>
      )}
    </div>,
    document.body,
  );
}
