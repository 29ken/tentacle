/**
 * The quick tune check that stands between "Play" and the count-in when one is
 * due (see tuneCheck.ts for when that is, and why it is rare).
 *
 * Deliberately one screenful of one instruction. It is not the tuner — the tuner
 * is a place you go to tune the whole instrument, and this is a doorway you pass
 * through in about a second on a fiddle that is already fine. Play any open
 * string; if it is in tune you get a tick and Start; if it is not, you get the
 * same plain-words instruction the guided tuner gives ("Too low — turn the A fine
 * tuner to the right a little") and can still start anyway.
 *
 * Nothing here ever starts the run by itself. The player taps Start (or Skip),
 * and that tap is what carries the run into `live.start` — an auto-start fired
 * from hearing a good string would run outside a user gesture, and iOS would let
 * the count-in exist without letting it make a sound.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { usePitch } from "../pitch/usePitch.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { useTunerLayout } from "../tuner/useTunerLayout.ts";
import { useBackButton } from "../ui/hardwareBack.ts";
import { useModalDialog } from "../ui/useFocusTrap.ts";
import { guidance, IN_TUNE_CENTS } from "../tuner/guide.ts";
import {
  openStringLabel,
  stableReading,
  toOpenString,
  type OpenStringReading,
} from "./tuneCheck.ts";
import type { TuneGate } from "./useTuneGate.ts";

const veil: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.55)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  // ABOVE the full-screen sheet, not merely above the page. Where there is notation the run is
  // played on `PerformStage` — an opaque fixed overlay at z-index 1000 whose own chrome climbs to
  // 1003 — and Play live is pressed while it is already up. At z-index 80 this card opened
  // UNDERNEATH the music: the press appeared to do nothing, the run sat held waiting on a button
  // nobody could see, and since only that button records the check, it was due again on the very
  // next press — a permanently dead Play live. 1100 is the app's "over a reader" tier (the age
  // gate, the sheet-prefs sheet, the crop editor), which is exactly what this is.
  zIndex: 1100,
};
const card: CSSProperties = { maxWidth: 380, width: "100%" };

export function TuneCheckOverlay({ gate }: { gate: TuneGate }) {
  const instrument = useInstrument((s) => s.instrument);
  const fineTuners = useTunerLayout((s) => s.fineTuners);
  const [reading, setReading] = useState<OpenStringReading | null>(null);
  // Strings heard in tune during this check. Not required — one is enough to
  // pass — but a player tuning up gets to see the set fill in.
  const [cleared, setCleared] = useState<string[]>([]);
  const framesRef = useRef<OpenStringReading[]>([]);

  const pitch = usePitch({
    onReading: (r) => {
      const open = toOpenString(r ? r.midi + r.cents / 100 : null, instrument);
      if (open == null) {
        framesRef.current = [];
        return;
      }
      framesRef.current = [...framesRef.current.slice(-11), open];
      const stable = stableReading(framesRef.current);
      if (!stable) return;
      setReading(stable);
      if (Math.abs(stable.cents) <= IN_TUNE_CENTS) {
        setCleared((prev) => (prev.includes(stable.name) ? prev : [...prev, stable.name]));
      }
    },
  });

  // The mic runs for as long as the check is up. No stop() in the cleanup, on
  // purpose — same as the Tuner: usePitch already releases on unmount, and its
  // generation counter drops a mic granted after the fact, so a cleanup here only
  // races that machinery. Handing the mic over before a run is explicit instead
  // (see `leave` below), which is the part that actually needs to be ordered.
  const start = pitch.start;
  useEffect(() => {
    void start();
  }, [start]);

  // Hand the microphone back BEFORE the run opens its own: the held action fires
  // synchronously, so without this the check's stream and the take's stream
  // overlap for a moment — which iOS does not reliably forgive.
  const leave = (decide: () => void) => () => {
    pitch.stop();
    decide();
  };

  // Android Back is a skip — the same answer as the Skip button, and never a punishment.
  // Unclaimed, the press fell through to whatever was under the veil: the stage's claim
  // closed the sheet behind it, or the practice screen popped with the check pending.
  useBackButton(leave(gate.skip));

  // Announced as a modal dialog, like every other full-screen surface portalled to the body:
  // without it the setup screen underneath stays in the accessibility tree, and a VoiceOver
  // swipe past "Start" lands on a covered control and activates it.
  const rootRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  useModalDialog(rootRef, skipRef);

  const hasFineTuners = fineTuners && instrument.id !== "bass";
  const advice =
    reading == null
      ? null
      : guidance(reading.cents, reading.name, hasFineTuners, instrument.id === "violin");
  const inTune = advice?.action === "in-tune";

  // Portalled to the body: a fixed overlay rendered inside a tab is trapped by
  // that tab's stacking context and would sit UNDER the bottom nav.
  return createPortal(
    <div ref={rootRef} style={veil} role="dialog" aria-modal="true" aria-label="Quick tune check">
      <div className="panel" style={card}>
        <h2 style={{ margin: "0 0 4px" }}>Quick tune check</h2>
        <p className="hint" style={{ marginTop: 0 }}>
          Play any open string — no fingers down. It only takes a second, and it
          means the colours you get are about your playing, not your pegs.
        </p>

        {/* One line: what to do about what we can hear. Reserves its own height so
            the card doesn't jump as readings come and go. */}
        <p
          aria-live="polite"
          style={{
            minHeight: "2.6em",
            display: "flex",
            alignItems: "center",
            fontWeight: 600,
            // --md-sys-color-primary is not a name this app defines, so this always
            // took the #7ad0a8 mint — 1.57:1 on the light card, and, worse, it sat
            // OUTSIDE the colourblind palette: html[data-cb] remaps --grade-green
            // (and its --tune-green alias) to blue precisely so a deuteran player
            // can read a tuning verdict, and a hardcoded green ignored that.
            color: inTune ? "var(--tune-green)" : undefined,
          }}
        >
          {pitch.error
            ? "No microphone — you can start anyway."
            : reading && advice
              ? inTune
                ? `${openStringLabel(reading.name)} is in tune ✓`
                : advice.label
              : "Listening…"}
        </p>

        {cleared.length > 0 && (
          <p className="hint" style={{ margin: "0 0 8px" }}>
            In tune: {cleared.map(openStringLabel).join(" · ")}
          </p>
        )}

        <div className="row" style={{ gap: 8 }}>
          {/* Skip is never punished: it starts the run, and quiets the check for
              a while rather than asking again on the very next take. */}
          <button ref={skipRef} className="text-btn" onClick={leave(gate.skip)}>
            Skip
          </button>
          {/* Starting out of tune is a skip, not a pass: the memory records that
              we asked and were waved off, never that the instrument was verified. */}
          <button
            className={inTune ? "primary" : "tonal"}
            onClick={leave(inTune ? gate.pass : gate.skip)}
          >
            {inTune ? "Start ▶" : "Start anyway"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
