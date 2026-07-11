import { useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useSheetPrefs, type PageDirection } from "../state/useSheetPrefs.ts";

/**
 * One-time prompt for sheet-music display prefs. Shown when the device has no saved
 * choice yet — new account, or the same account on a new device (screen sizes differ,
 * so it's asked per device). Swipe the three sizes to see how big the notes look, pick
 * one, and choose how pages turn. Writes to useSheetPrefs and calls onDone.
 *
 * ⚠️ Visual layout (carousel snap, sample proportions) wants on-device tuning.
 */
const SIZES: { idx: number; label: string; scale: number }[] = [
  { idx: 0, label: "Small", scale: 0.7 },
  { idx: 1, label: "Medium", scale: 1.0 },
  { idx: 2, label: "Large", scale: 1.5 },
];

/** A tiny bit of real-looking notation (staff + a few notes) to preview a size. */
function SampleSheet({ scale }: { scale: number }) {
  return (
    <svg
      width={220 * scale}
      height={80 * scale}
      viewBox="0 0 220 80"
      style={{ background: "#fff", borderRadius: 8, boxShadow: "0 1px 6px rgba(0,0,0,.15)" }}
      aria-hidden="true"
    >
      {[20, 32, 44, 56, 68].map((y) => (
        <line key={y} x1="10" y1={y} x2="210" y2={y} stroke="#333" strokeWidth="1" />
      ))}
      {/* treble-ish clef stroke + a run of noteheads */}
      <path d="M22 14 C 30 20, 30 62, 22 68" fill="none" stroke="#111" strokeWidth="3" />
      {[70, 100, 130, 160, 190].map((x, i) => {
        const cy = 62 - i * 6;
        return (
          <g key={x}>
            <ellipse cx={x} cy={cy} rx="7" ry="5" fill="#111" transform={`rotate(-20 ${x} ${cy})`} />
            <line x1={x + 6} y1={cy} x2={x + 6} y2={cy - 26} stroke="#111" strokeWidth="2" />
          </g>
        );
      })}
    </svg>
  );
}

export function SheetPrefsPrompt({ onDone }: { onDone: () => void }) {
  const setSizeIdx = useSheetPrefs((s) => s.setSizeIdx);
  const setDirection = useSheetPrefs((s) => s.setDirection);
  const [sel, setSel] = useState(1); // Medium
  const [direction, setDir] = useState<PageDirection>("horizontal");
  const trackRef = useRef<HTMLDivElement>(null);

  const onScroll = () => {
    const t = trackRef.current;
    if (!t || !t.clientWidth) return;
    setSel(Math.max(0, Math.min(SIZES.length - 1, Math.round(t.scrollLeft / t.clientWidth))));
  };

  const finish = () => {
    setSizeIdx(sel);
    setDirection(direction);
    onDone();
  };

  return createPortal(
    <div style={scrim} role="dialog" aria-label="Set up your sheet music">
      <div style={card}>
        <strong style={{ fontSize: "1.15rem" }}>How should sheet music look?</strong>
        <p className="hint" style={{ margin: "6px 0 10px" }}>
          Swipe to see how big the notes get, then pick what's comfortable to read.
        </p>

        <div ref={trackRef} onScroll={onScroll} style={track}>
          {SIZES.map((s) => (
            <div key={s.idx} style={slide}>
              <SampleSheet scale={s.scale} />
              <span style={{ marginTop: 8, fontWeight: 600 }}>{s.label}</span>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "center", gap: 6, marginTop: 8 }}>
          {SIZES.map((s) => (
            <span
              key={s.idx}
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: sel === s.idx ? "var(--accent, #6a5cff)" : "rgba(128,128,128,.4)",
              }}
            />
          ))}
        </div>

        <div style={{ marginTop: 18 }}>
          <span style={{ fontWeight: 600 }}>Turn pages by</span>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            {(["horizontal", "vertical"] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDir(d)}
                style={direction === d ? optSelected : opt}
              >
                {d === "horizontal" ? "Swipe ← →" : "Swipe ↑ ↓"}
              </button>
            ))}
          </div>
        </div>

        <button className="primary" style={{ marginTop: 20, width: "100%" }} onClick={finish}>
          Use these
        </button>
      </div>
    </div>,
    document.body,
  );
}

const scrim: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "rgba(0,0,0,.55)",
  display: "grid",
  placeItems: "center",
  padding: 16,
};
const card: CSSProperties = {
  width: "min(420px, 100%)",
  maxHeight: "90vh",
  overflowY: "auto",
  background: "var(--surface, #1c1c22)",
  color: "var(--text, #fff)",
  borderRadius: 18,
  padding: 20,
  boxShadow: "0 12px 40px rgba(0,0,0,.4)",
};
const track: CSSProperties = {
  display: "flex",
  overflowX: "auto",
  scrollSnapType: "x mandatory",
  gap: 0,
  WebkitOverflowScrolling: "touch",
};
const slide: CSSProperties = {
  flex: "0 0 100%",
  scrollSnapAlign: "center",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 150,
};
const opt: CSSProperties = {
  flex: 1,
  padding: "12px",
  borderRadius: 12,
  border: "1px solid rgba(128,128,128,.4)",
  background: "transparent",
  color: "inherit",
  fontWeight: 600,
  cursor: "pointer",
};
const optSelected: CSSProperties = {
  ...opt,
  border: "2px solid var(--accent, #6a5cff)",
  background: "rgba(106,92,255,.12)",
};
