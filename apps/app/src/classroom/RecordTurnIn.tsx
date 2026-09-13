/**
 * Record and turn in a take for an assignment that has NO piece attached — the
 * recital piece, a school part, four bars of a bowing the teacher demonstrated.
 * Anything the Library doesn't have.
 *
 * Nothing grades this: there's no score to compare a performance against, so the
 * take goes up unmarked and the teacher's hand mark becomes its grade. That is
 * the whole point of the flow, and it's why the button says "Turn in" rather
 * than reporting a number.
 *
 * The recorder itself is library/usePerformanceRecorder — reused rather than
 * copied a third time, because its constraints are exactly the ones wanted here:
 * echo-cancellation, noise-suppression and auto-gain OFF, which are tuned for
 * speech and wreck a performance (AGC pumps the dynamics, noise-suppression eats
 * sustained tones and the quiet tail of a bow stroke).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { community } from "../api/community.ts";
import { usePerformanceRecorder } from "../library/usePerformanceRecorder.ts";
import { useMetronome } from "../metronome/useMetronome.ts";
import { dropStashedTake, stashedTake } from "./pendingTakes.ts";
import { holdForReview, recordAgain } from "./takeReview.ts";

type Stage = "idle" | "recording" | "review" | "sending" | "sent";

/** What the server says the turn-in did. The card has to repaint from THIS —
 *  `submitted` is the field every surface reads (the recorder, the "N due this
 *  week" chip, the Stream's Upcoming rail, the red "Missing"), and guessing
 *  `done` in its place left all four saying the homework was never handed in. */
export type TurnedIn = Awaited<ReturnType<typeof community.submitAssignmentTake>>;

export function RecordTurnIn({
  token,
  classId,
  assignmentId,
  onTurnedIn,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  /** Called once the take is with the teacher, so the card can restate itself
   *  from what the server recorded rather than from a guess. */
  onTurnedIn: (result: TurnedIn) => void;
}) {
  // An optional click to play against. It sounds through the speakers and so
  // lands IN the take — deliberately: for a recording a teacher listens to,
  // hearing whether the student was actually with the beat is the useful part,
  // and there's no score to align it against instead.
  const [clickOn, setClickOn] = useState(false);
  const [bpm, setBpm] = useState(80);
  const metronome = useMetronome({
    bpm,
    beatsPerBar: 4,
    subdivision: 1,
    sound: "click",
    accents: [],
  });
  const [stage, setStage] = useState<Stage>("idle");
  const [take, setTake] = useState<{ blob: Blob; durationS: number } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Revoked on unmount and whenever a re-record replaces it, so listening back
  // to five attempts doesn't leak five blobs.
  const urlRef = useRef<string | null>(null);

  const swapPreview = useCallback((blob: Blob | null) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = blob ? URL.createObjectURL(blob) : null;
    setPreviewUrl(urlRef.current);
  }, []);

  /** Put a captured take up for review — the student listens, then turns it in.
   *  Held in the stash for as long as it is under review: the class screen shows
   *  one tab at a time, so a glance at Stream or "Your work" unmounts this panel
   *  and its state, and a take that lived only here was gone when they came back. */
  const showTake = useCallback(
    (blob: Blob, durationS: number) => {
      holdForReview(assignmentId, { blob, durationS });
      setTake({ blob, durationS });
      swapPreview(blob);
      setStage("review");
    },
    [assignmentId, swapPreview],
  );

  // A take can end without anybody asking: an interrupted audio session (a call
  // arrives, Siri takes the mic), or this panel being unmounted mid-record by a
  // swipe back out of the class. The recorder hands the bytes over on both paths
  // — and with nothing to hand them TO they were dropped on the floor, while the
  // recorder told the student "the take up to that point was saved" and a second
  // tap of Stop then said nothing had been recorded at all. A performance cannot
  // be re-played, so it is held (pendingTakes) and offered straight back here.
  const recorder = usePerformanceRecorder({
    onCaptured: (t) => showTake(t.blob, t.durationS),
  });

  // …and on the unmount path that hand-over lands after this panel is gone, so
  // coming back to the assignment is where the student meets it again.
  useEffect(() => {
    const held = stashedTake(assignmentId);
    if (held) showTake(held.blob, held.durationS);
  }, [assignmentId, showTake]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  // Leaving the screen mid-take must not leave a click running under the rest
  // of the app. Its own effect so it fires on unmount whatever stage the
  // recorder was in.
  const stopClick = metronome.stop;
  useEffect(() => () => stopClick(), [stopClick]);

  const begin = async () => {
    setError(null);
    // Recording over it is the student's answer to a take under review: let it
    // go, or it would be offered back again the next time they open the
    // assignment. But only once the mic has actually opened — letting go first
    // meant a refused mic (permission revoked, another app holding the input)
    // showed "● Recording 0:00" over a red error with the salvaged take already
    // gone. When start() fails the review stays exactly as it was.
    const opened = await recorder.start();
    if (!recordAgain(assignmentId, opened)) return;
    swapPreview(null);
    setTake(null);
    if (clickOn) await metronome.start();
    setStage("recording");
  };

  const finish = async () => {
    metronome.stop();
    const recorded = await recorder.stop();
    if (!recorded) {
      setError("Nothing was recorded — check the microphone and try again.");
      setStage("idle");
      return;
    }
    showTake(recorded.blob, recorded.durationS);
  };

  const send = async () => {
    if (!take) return;
    setStage("sending");
    setError(null);
    try {
      // No `score`: nothing graded this, and the server refuses to invent one.
      const result = await community.submitAssignmentTake(token, classId, assignmentId, {
        audio: take.blob,
        duration_s: take.durationS,
      });
      setStage("sent");
      swapPreview(null);
      dropStashedTake(assignmentId); // it's with the teacher; stop offering it back
      onTurnedIn(result);
    } catch (e) {
      setError((e as Error).message);
      setStage("review");
    }
  };

  if (stage === "sent") {
    return (
      <p className="hint" style={{ margin: "6px 0 0" }}>
        Turned in — your teacher will listen and mark it.
      </p>
    );
  }

  return (
    <div style={{ marginTop: 6 }}>
      {stage === "idle" && (
        <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button className="primary" onClick={() => void begin()}>
            ● Record your take
          </button>
          <label className="row" style={{ gap: 6, alignItems: "center", margin: 0 }}>
            <input
              type="checkbox"
              checked={clickOn}
              onChange={(e) => setClickOn(e.target.checked)}
            />
            <span className="hint" style={{ margin: 0 }}>
              Play with a click
            </span>
          </label>
          {clickOn && (
            <label className="row" style={{ gap: 6, alignItems: "center", margin: 0 }}>
              <input
                type="number"
                value={bpm}
                min={40}
                max={208}
                onChange={(e) => setBpm(Math.max(40, Math.min(208, Number(e.target.value) || 80)))}
                style={{ width: 72 }}
                aria-label="Tempo in beats per minute"
              />
              <span className="hint" style={{ margin: 0 }}>
                bpm
              </span>
            </label>
          )}
        </div>
      )}

      {stage === "recording" && (
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="chip chip-missing" aria-live="polite">
            ● Recording {Math.floor(recorder.elapsedS / 60)}:
            {String(recorder.elapsedS % 60).padStart(2, "0")}
          </span>
          <button className="primary" onClick={() => void finish()}>
            Stop
          </button>
        </div>
      )}

      {stage !== "idle" && stage !== "recording" && previewUrl && (
        <>
          <audio controls src={previewUrl} style={{ width: "100%", marginTop: 4 }} />
          <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap" }}>
            <button className="primary" onClick={() => void send()} disabled={stage === "sending"}>
              {stage === "sending" ? "Sending…" : "Turn in this take"}
            </button>
            <button
              className="text-btn"
              onClick={() => void begin()}
              disabled={stage === "sending"}
            >
              Record again
            </button>
          </div>
        </>
      )}

      {(error || recorder.error) && <p className="status-bad">{error ?? recorder.error}</p>}
    </div>
  );
}
