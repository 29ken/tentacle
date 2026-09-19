import { useEffect, type CSSProperties } from "react";
import {
  MenuToggle,
  menuActionLabelStyle,
  menuActionRowStyle,
  menuBackRowStyle,
  menuChevronStyle,
  menuDividerStyle,
  menuHintStyle,
  menuLabelStyle,
  menuPanelStyle,
  menuRowStyle,
} from "./readerMenu.tsx";
import { ChevronLeftIcon } from "../../ui/icons.tsx";
import { keysLabel, type PedalAction } from "./pagePedal.ts";
import { usePedalLearnListener, usePedalPrefs } from "./usePagePedal.ts";

/**
 * The ⚙ ▸ Page-turner panel — where a player who has just paired a pedal finds out whether the
 * app knows about it, and fixes it in one press if it does not.
 *
 * WHY THERE IS A SCREEN FOR THIS AT ALL, given the defaults already cover most pedals. Because
 * the failure is silent and indistinguishable from a flat battery: you step on it, nothing
 * happens, and there is nowhere to look. This panel answers the three questions that follow —
 * *is it on?* (a switch), *what keys is the app listening for?* (printed, in words), and *how do I
 * make MY pedal work?* (step on it while the row says "press your pedal"). The last one is the
 * important one: it turns an unbounded compatibility problem — every vendor, every mode, and the
 * reversed ones — into a five-second setup that needs no knowledge of what the pedal sends.
 *
 * The learn flow deliberately ADDS rather than replaces (see `assignKey`), so teaching it your
 * pedal never takes away the arrow keys of the Bluetooth keyboard sitting beside it.
 */
export function PedalSettingsPanel({ onBack }: { onBack: () => void }) {
  const map = usePedalPrefs((s) => s.map);
  const learning = usePedalPrefs((s) => s.learning);
  const setOn = usePedalPrefs((s) => s.setOn);
  const learn = usePedalPrefs((s) => s.learn);
  const reset = usePedalPrefs((s) => s.reset);

  usePedalLearnListener();

  // Leaving the panel with a row still armed would leave the reader deaf to the pedal — the turn
  // listener stands down while anything is learning — so closing it is also a cancel.
  useEffect(() => () => usePedalPrefs.getState().learn(null), []);

  return (
    <div style={menuPanelStyle} onClick={(e) => e.stopPropagation()}>
      <button style={menuBackRowStyle} onClick={onBack}>
        <span style={menuChevronStyle}>
          <ChevronLeftIcon size={18} />
        </span>
        <span style={menuActionLabelStyle}>Page-turner pedal</span>
      </button>

      <div style={menuDividerStyle} />

      <MenuToggle
        label="Foot pedal"
        hint="Turn pages with a Bluetooth pedal"
        on={map.on}
        onChange={setOn}
      />

      <div style={menuDividerStyle} />

      <LearnRow action="next" label="Next page" keys={map.next} learning={learning} onLearn={learn} />
      <LearnRow
        action="prev"
        label="Previous page"
        keys={map.prev}
        learning={learning}
        onLearn={learn}
      />

      <button style={menuActionRowStyle} onClick={reset} disabled={learning !== null}>
        <span style={menuActionLabelStyle}>Reset to defaults</span>
      </button>

      <div style={menuDividerStyle} />

      <p style={noteStyle}>
        Pair the pedal first in <strong style={strongStyle}>Settings ▸ Bluetooth</strong> — page
        turners connect as keyboards, so there is nothing to set up here once it is paired.
      </p>
      <p style={noteStyle}>
        Nothing happening? Put the pedal in a keyboard mode (arrow keys, or page up/down). A
        volume-button mode can’t reach the app.
      </p>
    </div>
  );
}

/**
 * One direction: which keys currently turn that way, and a button that arms the learner.
 *
 * The armed state takes over the whole row rather than opening a dialog — the player's hands are
 * on an instrument and their foot is on the pedal, so the fewer things to dismiss the better, and
 * the row itself is where the answer will appear a moment later.
 */
function LearnRow({
  action,
  label,
  keys,
  learning,
  onLearn,
}: {
  action: PedalAction;
  label: string;
  keys: string[];
  learning: PedalAction | null;
  onLearn: (a: PedalAction | null) => void;
}) {
  const armed = learning === action;
  return (
    <div style={menuRowStyle}>
      <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
        <span style={menuLabelStyle}>{label}</span>
        <span style={{ ...menuHintStyle, flex: "1 1 auto", minWidth: 0 }}>
          {armed ? "Press your pedal…" : keysLabel(keys)}
        </span>
      </span>
      <button
        style={learnBtnStyle(armed)}
        aria-label={armed ? `Cancel learning ${label}` : `Set the pedal for ${label}`}
        disabled={learning !== null && !armed}
        onClick={() => onLearn(armed ? null : action)}
      >
        {armed ? "Cancel" : "Set"}
      </button>
    </div>
  );
}

const learnBtnStyle = (armed: boolean): CSSProperties => ({
  minWidth: 58,
  height: 30,
  padding: "0 10px",
  borderRadius: 8,
  border: "none",
  background: armed ? "#fff" : "rgba(255,255,255,.12)",
  color: armed ? "#111" : "#fff",
  fontFamily: "inherit",
  fontSize: "0.8125rem",
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

const noteStyle: CSSProperties = {
  margin: 0,
  padding: "4px 8px 8px",
  fontSize: "0.6875rem",
  lineHeight: 1.4,
  color: "rgba(255,255,255,.5)",
};

const strongStyle: CSSProperties = { color: "rgba(255,255,255,.72)", fontWeight: 600 };
