/**
 * Lessons — record (or import) a music lesson, get a transcript + AI summary,
 * and browse every past lesson. Standalone: results are stored locally and not
 * (yet) folded into the Student Model.
 *
 * Reached as a full-screen tool from the Studio tab. Internal states: the list,
 * a live recording, a processing spinner, and a selected lesson's detail.
 */
import { useRef, useState } from "react";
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
  failed: "Couldn't process that lesson. Check your connection and try again.",
};

export function LessonsView() {
  const lessons = useLessons((s) => s.lessons);
  const add = useLessons((s) => s.add);
  const recorder = useLessonRecorder();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const selected = lessons.find((l) => l.id === selectedId) ?? null;

  async function ingest(audio: Blob, ext: string) {
    setError(null);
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
    const blob = await recorder.stop();
    if (blob) await ingest(blob, recorder.ext);
    else setError("Nothing was recorded — check microphone access.");
  }

  if (selected) {
    return <LessonDetail lesson={selected} onBack={() => setSelectedId(null)} />;
  }

  if (processing) {
    return (
      <div style={{ display: "grid", placeItems: "center", gap: 12, padding: "40px 0" }}>
        <span className="spinner" aria-hidden="true" />
        <p className="hint" style={{ margin: 0, textAlign: "center" }}>
          Transcribing and summarizing your lesson… this can take a little while for a long recording.
        </p>
      </div>
    );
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
              if (f) void ingest(f, (f.name.split(".").pop() || "m4a").toLowerCase());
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
