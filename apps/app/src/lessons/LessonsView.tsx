/**
 * Lessons — record (or import) a music lesson, get a transcript + AI summary,
 * and browse every past lesson. Standalone: results are stored locally and not
 * (yet) folded into the Student Model.
 *
 * Reached as a full-screen tool from the Studio tab. Internal states: the list,
 * a live recording, a processing spinner, and a selected lesson's detail.
 */
import { useEffect, useRef, useState } from "react";
import { processLesson, type LessonError } from "../api/lessons.ts";
import { lessonFromResult, useLessons } from "../state/lessons.ts";
import { useLessonRecorder } from "./useLessonRecorder.ts";
import { LessonDetail } from "./LessonDetail.tsx";

function fmtClock(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

const ERROR_MESSAGE: Record<LessonError, string> = {
  "signed-out": "Sign in to process lessons — the transcript and summary are made on the server.",
  unconfigured: "Lesson transcription isn't set up on this server yet (missing API key).",
  "too-large": "That recording is too long to upload. Try a shorter clip.",
  "timed-out":
    "This lesson took too long to process and timed out. It may be very long, or the server's transcription service may be unreachable — try a shorter clip, or check the server.",
  failed: "Couldn't process that lesson. Check your connection and try again.",
};

/**
 * Processing progress. NOTE: the server runs the whole pipeline in one request
 * and reports no intermediate progress, so this bar is an ESTIMATE from elapsed
 * time vs. a rough expected duration (calibrated by the audio length) — it eases
 * toward but never reaches 100% until the real result lands. Honest signal of
 * "it's working and roughly how far", not a true server-reported percentage.
 */
function ProcessingProgress({ estAudioS }: { estAudioS: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
    return () => window.clearInterval(id);
  }, []);

  // Rough model: brief upload, transcription ~0.5× audio length, summary ~20s.
  const uploadS = 8;
  const transcribeS = Math.max(10, 0.5 * estAudioS);
  const total = uploadS + transcribeS + 20;
  const pct = Math.min(92, Math.round((elapsed / total) * 100));
  const stage =
    elapsed < uploadS
      ? "Uploading…"
      : elapsed < uploadS + transcribeS
        ? "Transcribing (any language)…"
        : "Writing the summary…";

  return (
    <div style={{ display: "grid", placeItems: "center", gap: 14, padding: "40px 0", width: "100%" }}>
      <span className="spinner" aria-hidden="true" />
      <div style={{ width: "min(340px, 80%)", display: "grid", gap: 6 }}>
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${Math.max(3, pct)}%` }} />
        </span>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem" }}>
          <span className="hint" style={{ margin: 0 }}>{stage}</span>
          <span className="mono hint" style={{ margin: 0 }}>
            ~{pct}% · {fmtClock(Math.floor(elapsed))}
          </span>
        </div>
      </div>
      <p className="hint" style={{ margin: 0, textAlign: "center", maxWidth: 320 }}>
        A longer lesson takes longer — you can leave this screen open.
      </p>
    </div>
  );
}

export function LessonsView() {
  const lessons = useLessons((s) => s.lessons);
  const add = useLessons((s) => s.add);
  const recorder = useLessonRecorder();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [estAudioS, setEstAudioS] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const selected = lessons.find((l) => l.id === selectedId) ?? null;

  async function ingest(audio: Blob, ext: string, audioS: number) {
    setError(null);
    setEstAudioS(audioS);
    setProcessing(true);
    const outcome = await processLesson(audio, `lesson.${ext}`);
    setProcessing(false);
    if (!outcome.ok) {
      setError(outcome.detail ? `${ERROR_MESSAGE[outcome.error]} (${outcome.detail})` : ERROR_MESSAGE[outcome.error]);
      return;
    }
    const lesson = lessonFromResult(outcome.result, "", new Date().toISOString());
    add(lesson);
    setSelectedId(lesson.id);
  }

  async function stopAndProcess() {
    const seconds = recorder.elapsedS; // known recording length, for the progress estimate
    const blob = await recorder.stop();
    if (blob) await ingest(blob, recorder.ext, seconds);
    else setError("Nothing was recorded — check microphone access.");
  }

  if (selected) {
    return <LessonDetail lesson={selected} onBack={() => setSelectedId(null)} />;
  }

  if (processing) {
    return <ProcessingProgress estAudioS={estAudioS} />;
  }

  if (recorder.status === "recording") {
    return (
      <div style={{ display: "grid", placeItems: "center", gap: 16, padding: "40px 0" }}>
        <span className="rec-dot" aria-hidden="true" style={{
          width: 16, height: 16, borderRadius: "50%", background: "var(--danger, #e5484d)",
        }} />
        <p className="mono" style={{ margin: 0, fontSize: "2rem" }}>{fmtClock(recorder.elapsedS)}</p>
        <p className="hint" style={{ margin: 0 }}>Recording the lesson…</p>
        <button className="primary" onClick={stopAndProcess}>Stop &amp; process</button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="feed-section">
        <div className="feed-section-head">
          <h2>Lessons</h2>
        </div>
        <p className="hint" style={{ margin: "0 0 10px" }}>
          Record your lesson and Tentacle transcribes it (any language) and writes a summary —
          key topics, teacher feedback, and what to practise.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="primary" onClick={() => void recorder.start()}>Record a lesson</button>
          <button className="chip" onClick={() => fileRef.current?.click()}>Import audio</button>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) {
                // Rough duration from file size (compressed audio ≈ 16 KB/s) —
                // only used to calibrate the progress estimate.
                const estS = Math.max(30, Math.round(f.size / 16_000));
                void ingest(f, (f.name.split(".").pop() || "m4a").toLowerCase(), estS);
              }
            }}
          />
        </div>
        {recorder.error && (
          <p className="hint" style={{ margin: "8px 0 0", color: "var(--danger, #e5484d)" }}>
            Microphone: {recorder.error}
          </p>
        )}
        {error && (
          <p className="hint" style={{ margin: "8px 0 0", color: "var(--danger, #e5484d)" }}>
            {error}
          </p>
        )}
      </section>

      {lessons.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          No lessons yet. Record one after your next lesson and it'll appear here.
        </p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {lessons.map((l) => (
            <button
              key={l.id}
              onClick={() => setSelectedId(l.id)}
              className="feed-section"
              style={{
                textAlign: "left",
                border: "none",
                cursor: "pointer",
                color: "inherit",
                display: "grid",
                gap: 2,
              }}
            >
              <span style={{ fontWeight: 600 }}>{l.title}</span>
              <span className="hint">
                {new Date(l.createdAt).toLocaleDateString()}
                {l.languages.length ? ` · ${l.languages.join(", ")}` : ""}
              </span>
              {l.summary.headline && (
                <span className="hint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {l.summary.headline}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
