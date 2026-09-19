import type { CSSProperties, ReactNode } from "react";
import { TOUCH_TARGET_PX } from "../annot/StampPalette.tsx";

/**
 * The reader settings menu — the small dark card that hangs off the ⚙ in a reader's top bar.
 *
 * WHY IT LIVES HERE. The library has two readers (`PdfReader` for a scan, `FullscreenScore` for
 * an engraved MusicXML score) and they are deliberately ONE reader with one habit set: same top
 * bar, same auto-hide, same filmstrip, same marking tools. The settings menu was the last piece
 * that existed in only one of them — so the score reader grew a bar of unexplained glyphs while
 * the scan reader put the same kinds of choice behind ⚙ with words next to them.
 *
 * Both now render this module's rows, which is what stops the two menus drifting apart again: a
 * padding tweak or a new switch shape lands in both readers or in neither. Only the CONTENTS
 * differ, and only where the documents genuinely differ (a scan can be cropped and re-ordered; a
 * score can be re-engraved at another note size and re-paginated).
 */

// --- the card ----------------------------------------------------------------

/**
 * A column of rows under the top bar, with its own scroll if it outgrows the viewport so a
 * sub-panel never runs off the bottom on a phone. Positioned against the reader's overlay, hard
 * against the right edge — it must read as hanging off the ⚙ it came from.
 */
export const menuPanelStyle: CSSProperties = {
  position: "absolute",
  top: `calc(env(safe-area-inset-top, 0px) + ${TOUCH_TARGET_PX + 24}px)`,
  right: "calc(env(safe-area-inset-right, 0px) + 10px)",
  zIndex: 1003,
  width: 268,
  maxWidth: "calc(100vw - 20px)",
  maxHeight: "calc(100vh - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px) - 120px)",
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  padding: 8,
  borderRadius: 16,
  background: "rgba(24,24,26,.96)",
  color: "#fff",
  boxShadow: "0 12px 40px rgba(0,0,0,.5)",
  WebkitOverflowScrolling: "touch",
};

/** A settings row with a label on the left and a control on the right. */
export const menuRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  padding: "8px 8px",
  minHeight: 40,
};

/** A full-width tappable row (opens a sub-panel or runs an action). */
export const menuActionRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  padding: "10px 8px",
  minHeight: 44,
  width: "100%",
  border: "none",
  background: "transparent",
  color: "#fff",
  cursor: "pointer",
  textAlign: "left",
  borderRadius: 10,
};

export const menuBackRowStyle: CSSProperties = {
  ...menuActionRowStyle,
  justifyContent: "flex-start",
  gap: 6,
  fontWeight: 600,
};

export const menuLabelStyle: CSSProperties = {
  fontSize: "0.875rem",
  color: "rgba(255,255,255,.92)",
};

export const menuActionLabelStyle: CSSProperties = {
  fontSize: "0.875rem",
  color: "#fff",
};

export const menuHintStyle: CSSProperties = {
  fontSize: "0.6875rem",
  color: "rgba(255,255,255,.45)",
  flex: "0 0 auto",
};

export const menuChevronStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  fontSize: 14, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  color: "rgba(255,255,255,.55)",
  flex: "0 0 auto",
};

export const menuDividerStyle: CSSProperties = {
  height: 1,
  background: "rgba(255,255,255,.1)",
  margin: "4px 6px",
};

/** A segmented control (page-turn axis, spread, animation, note size). */
export const segGroupStyle: CSSProperties = {
  display: "flex",
  gap: 4,
  padding: 3,
  borderRadius: 10,
  background: "rgba(255,255,255,.08)",
  flex: "0 0 auto",
};

export const segBtnStyle = (on: boolean): CSSProperties => ({
  minWidth: 40,
  height: 30,
  padding: "0 10px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 8,
  border: "none",
  background: on ? "#fff" : "transparent",
  color: on ? "#111" : "rgba(255,255,255,.85)",
  fontSize: "0.875rem",
  fontWeight: on ? 600 : 400,
  lineHeight: 1,
  cursor: "pointer",
  flex: "1 1 auto",
});

/** The little iOS-style switch used for the boolean display prefs. */
export const switchTrackStyle = (on: boolean): CSSProperties => ({
  position: "relative",
  width: 44,
  height: 26,
  borderRadius: 999,
  border: "none",
  padding: 0,
  flex: "0 0 auto",
  cursor: "pointer",
  background: on ? "#34c759" : "rgba(255,255,255,.22)",
  transition: "background .15s",
});

export const switchKnobStyle = (on: boolean): CSSProperties => ({
  position: "absolute",
  top: 3,
  left: on ? 21 : 3,
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: "#fff",
  transition: "left .15s",
  boxShadow: "0 1px 2px rgba(0,0,0,.4)",
});

// --- rows --------------------------------------------------------------------

/**
 * A labelled on/off switch row.
 *
 * `disabled` dims the row and refuses the tap while a choice is not the user's to make yet — the
 * score reader's per-page layout, for instance, cannot flip while pixel ink is pinned to the
 * layout it was drawn on. The hint is where the reason goes, so a dead-looking switch is never
 * unexplained.
 */
export function MenuToggle({
  label,
  hint,
  on,
  onChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  on: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div style={disabled ? { ...menuRowStyle, opacity: 0.45 } : menuRowStyle}>
      <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
        <span style={menuLabelStyle}>{label}</span>
        {hint && <span style={menuHintStyle}>{hint}</span>}
      </span>
      <button
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        style={switchTrackStyle(on)}
        onClick={() => onChange(!on)}
      >
        <span style={switchKnobStyle(on)} />
      </button>
    </div>
  );
}

/**
 * A labelled segmented control — the shape every either/or display choice in these menus takes.
 * `stacked` puts the segments on their own line under the label, for a group too wide to sit
 * beside one (four note-size presets, three page-turn animations).
 */
export function MenuSegmented<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  stacked = false,
  disabled = false,
}: {
  label: string;
  hint?: ReactNode;
  value: T;
  /**
   * `[value, contents]`, plus an optional accessible NAME as a third element.
   *
   * Most rows here are word buttons ("Single"/"Double"), where the visible text is
   * the name and nothing more is needed. An ICON-ONLY row has no name at all: the
   * icons route through ui/icons.tsx, whose frame sets aria-hidden, and the row's
   * `label` is an unassociated sibling <span>. Those options announced as bare
   * "button, selected" — which, on the page-turn row, is a control that flips the
   * reader's whole paging axis with nothing to say which one is which.
   */
  options: readonly (readonly [T, ReactNode, (string | undefined)?])[];
  onChange: (v: T) => void;
  stacked?: boolean;
  disabled?: boolean;
}) {
  const row: CSSProperties = stacked
    ? { ...menuRowStyle, flexDirection: "column", alignItems: "stretch", gap: 8 }
    : menuRowStyle;
  return (
    <div style={disabled ? { ...row, opacity: 0.45 } : row}>
      <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
        <span style={menuLabelStyle}>{label}</span>
        {hint && <span style={menuHintStyle}>{hint}</span>}
      </span>
      {/* Named as a group, so the row's own label is announced with the choice —
          the visible <span> above is a sibling, not an accessible name. */}
      <div style={segGroupStyle} role="group" aria-label={label}>
        {options.map(([key, text, name]) => (
          <button
            key={key}
            style={segBtnStyle(value === key)}
            aria-pressed={value === key}
            aria-label={name}
            title={name}
            disabled={disabled}
            onClick={() => onChange(key)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
