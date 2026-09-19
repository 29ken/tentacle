import type { CSSProperties, ReactNode } from "react";
import { TempoSlider } from "../components/TempoSlider.tsx";
import type { LiveSettings } from "./LiveSettings.tsx";

/**
 * The play-along conditions, ON THE SHEET.
 *
 * WHY THEY MOVED. "Play along live" used to land on a setup page — a one-line preview of the
 * music, a tempo slider, two bar-number boxes, a row of checkboxes — and only THEN, on Play, put
 * the actual page of music up. The setup screen asked every question away from the one thing that
 * answers them: the notation. You cannot pick "bars 9 to 16" from a number box without already
 * knowing where bar 9 is, and a tempo means nothing next to a strip of one system. So the setup
 * screen is gone for a live take (it remains under "Upload a recording", which really is a file
 * flow) and its controls live here, docked to the reader's own bottom bar beside Play live.
 *
 * WHAT EACH ONE IS.
 *  • Tempo — the slider, ± nudges and tap-tempo, unchanged (`TempoSlider`); the run starts at
 *    whatever it reads.
 *  • Section — the bar-range boxes, replaced by TAPPING THE MUSIC: the panel asks for a first
 *    measure, then a last one, and the sheet itself takes those two taps (see `PerformStage`'s
 *    `picking`). Same slice the number boxes drove, chosen where it is legible.
 *  • Metronome / Melody guide — `useLiveSettings`, verbatim. The guide needs headphones (it would
 *    otherwise bleed into the mic and be graded as your playing), so when it can't be switched on
 *    the chip opens the headphone panel instead of silently refusing.
 *  • Expressive — the grader's one option, with the same "?" explainer it has always had.
 *
 * TWO SURFACES, ONE STYLE. The chips are the stage's own chrome (white on the translucent black
 * bar, like the ✕ and the transport). The panel above them is a normal app surface — the same
 * card, the same `TempoSlider`, the same `.check` labels as everywhere else — because the controls
 * inside it ARE the app's controls; only their address changed.
 */

/** Which panel is open above the chips (null = just the chips). */
export type StagePanel = "tempo" | "section" | "guide" | "expressive" | null;
/** Which end of the section the next tap on the music sets (null = not picking). */
export type SectionPick = "start" | "end" | null;

export interface StageControlsProps {
  /** Playback tempo, and the score's own marking for the slider's snap-back. */
  bpm: number;
  scoreBpm: number | null;
  onBpm: (bpm: number) => void;
  /** How many printed bars the piece has — fewer than two hides the section control. */
  barCount: number;
  /** The chosen section (null/null = the whole piece). */
  fromBar: number | null;
  toBar: number | null;
  onClearSection: () => void;
  /** The measure-tap state machine (the taps land on the sheet, not here). */
  pick: SectionPick;
  onPick: (pick: SectionPick) => void;
  /** The first bar tapped, while waiting for the second. */
  pendingFrom: number | null;
  loop: boolean;
  onLoop: (on: boolean) => void;
  /** Metronome / melody guide / headphone state — `useLiveSettings`. */
  settings: LiveSettings;
  /** The grader's expressive-intonation option. Omit the setter to hide the chip. */
  expressive?: boolean;
  onExpressive?: (on: boolean) => void;
  panel: StagePanel;
  onPanel: (panel: StagePanel) => void;
}

export function StageControls({
  bpm,
  scoreBpm,
  onBpm,
  barCount,
  fromBar,
  toBar,
  onClearSection,
  pick,
  onPick,
  pendingFrom,
  loop,
  onLoop,
  settings,
  expressive,
  onExpressive,
  panel,
  onPanel,
}: StageControlsProps) {
  const a = settings.accompaniment;
  const hasSection = fromBar != null || toBar != null;
  const from = Math.max(1, Math.min(fromBar ?? 1, barCount));
  const to = Math.max(from, Math.min(toBar ?? barCount, barCount));

  /** Open a panel, or close it if it is the one already open (each chip is a toggle). */
  const toggle = (p: Exclude<StagePanel, null>) => onPanel(panel === p ? null : p);

  /** The section chip: always starts a fresh pick, so one tap gets you straight to
   *  "tap the first measure" — the current range stays until a new pair completes. */
  const openSection = () => {
    if (panel === "section") {
      onPanel(null);
      onPick(null);
      return;
    }
    onPanel("section");
    onPick("start");
  };

  return (
    <div style={wrapStyle}>
      {panel && (
        <div style={panelStyle} role="dialog" aria-modal="true" aria-label={PANEL_TITLE[panel]}>
          <div style={panelHeadStyle}>
            <strong style={{ fontSize: "0.85rem" }}>{PANEL_TITLE[panel]}</strong>
            <button
              type="button"
              style={panelCloseStyle}
              onClick={() => {
                onPanel(null);
                onPick(null);
              }}
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          {panel === "tempo" && (
            <>
              <TempoSlider bpm={bpm} onChange={onBpm} scoreBpm={scoreBpm} />
              <p className="hint" style={hintStyle}>
                Play live counts you in and runs at this tempo — drag it down to learn the notes,
                back up to perform them.
              </p>
            </>
          )}

          {panel === "section" && (
            <>
              {pick ? (
                <p className="hint" style={hintStyle}>
                  {pick === "start"
                    ? "Tap any measure on the sheet to set where the section starts."
                    : `Start: bar ${pendingFrom}. Now tap any measure to set where it ends (the same bar makes a one-bar loop).`}
                </p>
              ) : (
                <p className="hint" style={hintStyle}>
                  {hasSection
                    ? "Play live runs just this section — and only these bars are graded."
                    : "Pick two measures on the sheet and Play live runs just that stretch."}
                </p>
              )}
              {hasSection && (
                <p style={{ margin: "2px 0 0", fontSize: "0.85rem" }}>
                  <strong>
                    Bars {from}–{to}
                  </strong>{" "}
                  of {barCount}
                </p>
              )}
              <div
                className="row"
                style={{ gap: 8, marginTop: 8, flexWrap: "wrap", alignItems: "center" }}
              >
                {hasSection && (
                  <label className="check" title="Play the selection again when it ends">
                    <input
                      type="checkbox"
                      checked={loop}
                      onChange={(e) => onLoop(e.target.checked)}
                    />
                    Loop
                  </label>
                )}
                {!pick && (
                  <button className="tonal" onClick={() => onPick("start")}>
                    {hasSection ? "Pick again" : "Pick measures"}
                  </button>
                )}
                {pick && (
                  <button className="tonal" onClick={() => onPick(null)}>
                    Cancel
                  </button>
                )}
                {hasSection && (
                  <button
                    className="tonal"
                    onClick={() => {
                      onClearSection();
                      onPick(null);
                    }}
                  >
                    Whole piece
                  </button>
                )}
              </div>
            </>
          )}

          {panel === "guide" && (
            <>
              <p className="hint" style={hintStyle}>
                {settings.onSpeaker
                  ? "Audio is on the speaker, so the guide stays off — it would bleed into the mic and be graded as your playing."
                  : settings.headphones?.likely
                    ? `Headphones detected (${settings.headphones.reason}) — the guide is ready.`
                    : "The melody guide plays the line you're reading, so it needs headphones — on the speaker the mic would hear it and grade it as you."}
              </p>
              <div
                className="row"
                style={{ gap: 10, marginTop: 8, flexWrap: "wrap", alignItems: "center" }}
              >
                <label
                  className="check"
                  title={
                    settings.onSpeaker ? "Audio is on the speaker — connect headphones" : undefined
                  }
                >
                  <input
                    type="checkbox"
                    checked={settings.confirmed && !settings.onSpeaker}
                    disabled={settings.onSpeaker}
                    onChange={(e) => settings.setConfirmed(e.target.checked)}
                  />
                  I'm using headphones
                </label>
                <button className="tonal" onClick={settings.recheck}>
                  Re-check
                </button>
              </div>
            </>
          )}

          {panel === "expressive" && (
            <p className="hint" style={hintStyle}>
              <strong>Expressive intonation</strong> grades you the way advanced players actually
              tune: leading tones and high notes are allowed to sit slightly sharp, so you won't be
              marked down for those musical stretches. Leave it off for strict, even-tempered
              tuning.
            </p>
          )}
        </div>
      )}

      <div style={rowStyle}>
        <Chip on={panel === "tempo"} onClick={() => toggle("tempo")} title="Playback tempo">
          Tempo · {bpm}
        </Chip>

        {barCount > 1 && (
          <Chip
            on={panel === "section" || hasSection}
            onClick={openSection}
            title="Play just part of the piece"
          >
            {hasSection ? `Bars ${from}–${to}` : "Section"}
          </Chip>
        )}

        <Chip
          on={a.metronome}
          onClick={() => settings.setMetronome(!a.metronome)}
          title="Click through the take"
        >
          Metronome
        </Chip>

        <Chip
          on={a.melody}
          onClick={() => {
            // It cannot sound on the speaker, so say why (and offer the headphone
            // confirmation) rather than presenting a switch that does nothing.
            if (!settings.canGuide) return toggle("guide");
            settings.setMelody(!a.melody);
          }}
          title={settings.canGuide ? "Play the line under you" : "Headphones required"}
          dim={!settings.canGuide}
        >
          Melody guide
        </Chip>

        {onExpressive && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Chip
              on={Boolean(expressive)}
              onClick={() => onExpressive(!expressive)}
              title="Forgive sharp leading tones / high notes (advanced)"
            >
              Expressive
            </Chip>
            <Chip
              on={panel === "expressive"}
              onClick={() => toggle("expressive")}
              title="What is expressive intonation?"
              round
            >
              ?
            </Chip>
          </span>
        )}
      </div>
    </div>
  );
}

const PANEL_TITLE: Record<Exclude<StagePanel, null>, string> = {
  tempo: "Tempo",
  section: "Section",
  guide: "Melody guide",
  expressive: "Expressive intonation",
};

/** One chip on the stage's bottom bar — the same white-on-black chrome as the ✕ and the transport. */
function Chip({
  on,
  dim,
  round,
  onClick,
  title,
  children,
}: {
  on: boolean;
  /** Available but not currently usable (the guide without headphones) — reads muted, still taps. */
  dim?: boolean;
  /** A circle, for the one-glyph "?" button. */
  round?: boolean;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      style={{
        ...chipStyle,
        ...(round ? chipRoundStyle : null),
        background: on ? "#fff" : "rgba(255,255,255,.14)",
        color: on ? "#111" : "#fff",
        borderColor: on ? "#fff" : "rgba(255,255,255,.3)",
        opacity: dim && !on ? 0.6 : 1,
      }}
    >
      {children}
    </button>
  );
}

/** Anchor for the floating panel; the chips themselves are the flow. */
const wrapStyle: CSSProperties = {
  position: "relative",
  display: "flex",
  minWidth: 0,
};

const rowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  flexWrap: "wrap",
  minWidth: 0,
};

const chipStyle: CSSProperties = {
  height: 34,
  padding: "0 12px",
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  borderRadius: 999,
  border: "1px solid",
  fontSize: "0.78rem",
  fontWeight: 600,
  lineHeight: 1,
  whiteSpace: "nowrap",
  cursor: "pointer",
  flex: "0 0 auto",
};

const chipRoundStyle: CSSProperties = {
  width: 34,
  padding: 0,
  justifyContent: "center",
  fontSize: "0.9rem",
};

/**
 * The panel floats ABOVE the bar rather than growing it: the reader re-fits its page to the
 * height the bar leaves (see `stageInsets`), and re-laying-out a page of music every time
 * someone opens the tempo drawer would be both expensive and jarring. A menu covers; it
 * doesn't reflow.
 */
const panelStyle: CSSProperties = {
  position: "absolute",
  bottom: "calc(100% + 10px)",
  left: 0,
  width: "min(420px, 86vw)",
  maxHeight: "46vh",
  overflowY: "auto",
  padding: "12px 14px 14px",
  borderRadius: 14,
  background: "var(--md-surface-container-lowest)",
  color: "var(--md-on-surface)",
  boxShadow: "0 10px 34px rgba(0,0,0,.45)",
  textAlign: "left",
};

const panelHeadStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  marginBottom: 2,
};

// The ✕ is a glyph, not a label: its font-size is its width inside a 30px
// circle, so it stays px while the panel's title and hints follow the text-size
// setting in rem. Scaled up it would crowd the circle; scaled down it would
// float in it.
const panelCloseStyle: CSSProperties = {
  width: 30,
  height: 30,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "transparent",
  color: "inherit",
  fontSize: 15,
  lineHeight: 1,
  cursor: "pointer",
};

const hintStyle: CSSProperties = {
  margin: "4px 0 0",
  fontSize: "0.78rem",
};
