/**
 * "Turn in this take" — the submit step of class homework, shown on the live
 * results screen right under the score.
 *
 * The take and the grade travel together: this uploads the recording the student
 * just played WITH the score it earned, so the teacher's roster can say who got
 * what and play back the performance behind it. Nothing else marks the
 * assignment done — the honour-system checkbox is gone wherever there's a piece
 * to play.
 *
 * Renders nothing unless a class assignment is armed and a graded take is in
 * hand, so the live view can mount it unconditionally.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTf } from "../i18n.ts";
import {
  lastTakeSubmitted,
  pendingTurnIn,
  subscribeTurnIn,
  turnInTake,
  type PendingTurnIn,
} from "./homeworkReporter.ts";

export default function HomeworkTurnIn({ recordingUrl }: { recordingUrl: string | null }) {
  const take = useSyncExternalStore<PendingTurnIn | null>(
    subscribeTurnIn,
    pendingTurnIn,
    () => null,
  );
  const submitted = useSyncExternalStore(subscribeTurnIn, lastTakeSubmitted, () => false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tf = useTf();

  // A new take clears the last one's error, so a failed attempt doesn't shadow
  // the run that follows it.
  useEffect(() => setError(null), [take?.runId]);

  if (submitted) {
    return (
      <p className="hint" style={{ marginTop: 8 }}>
        ✓ Turned in — your teacher can hear this take.
      </p>
    );
  }
  if (!take) return null;

  const send = async () => {
    if (!recordingUrl || busy) return;
    setBusy(true);
    setError(null);
    try {
      await turnInTake(recordingUrl);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button className="primary" onClick={() => void send()} disabled={busy || !recordingUrl}>
          {busy ? "Sending…" : tf("Turn in this take · {score}", { score: Math.round(take.score) })}
        </button>
        <span className="hint" style={{ flex: 1, minWidth: 180, margin: 0 }}>
          {recordingUrl
            ? tf("Sends this recording and its score to {title}.", { title: take.assignmentTitle })
            : "No recording was captured for this take, so there's nothing to turn in."}
        </span>
      </div>
      {error && <p className="status-bad">{error}</p>}
    </div>
  );
}
