/**
 * One lesson: the AI summary (headline · topics · teacher feedback · practice
 * checklist · pieces) and the full corrected transcript. Speaker- and
 * language-labelled segments; audio playback + tap-to-jump is a fast-follow.
 */
import { useState } from "react";
import { useLessons, type Lesson } from "../state/lessons.ts";

function fmtDuration(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

function Section({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>{title}</h2>
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
        {items.map((it, i) => (
          <li key={i} style={{ fontSize: "0.9rem" }}>
            {it}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LessonDetail({ lesson, onBack }: { lesson: Lesson; onBack: () => void }) {
  const remove = useLessons((s) => s.remove);
  const rename = useLessons((s) => s.rename);
  const [showTranscript, setShowTranscript] = useState(false);
  const s = lesson.summary;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="feed-section-head">
        <button className="text-btn" onClick={onBack}>
          ← All lessons
        </button>
        <button
          className="text-btn"
          style={{ opacity: 0.7 }}
          onClick={() => {
            if (confirm("Delete this lesson?")) {
              remove(lesson.id);
              onBack();
            }
          }}
        >
          Delete
        </button>
      </div>

      <section className="feed-section">
        <input
          value={lesson.title}
          onChange={(e) => rename(lesson.id, e.target.value)}
          aria-label="Lesson title"
          style={{
            font: "inherit",
            fontWeight: 700,
            fontSize: "1.1rem",
            background: "none",
            border: "none",
            width: "100%",
            color: "inherit",
          }}
        />
        <p className="hint" style={{ margin: "2px 0 0" }}>
          {new Date(lesson.createdAt).toLocaleDateString()} · {fmtDuration(lesson.durationS)}
          {lesson.languages.length ? ` · ${lesson.languages.join(", ")}` : ""}
        </p>
        {s.headline && <p style={{ margin: "8px 0 0", fontSize: "0.95rem" }}>{s.headline}</p>}
      </section>

      <Section title="What was covered" items={s.topics} />
      <Section title="Teacher feedback" items={s.teacher_feedback} />
      <Section title="Practice this week" items={s.practice_checklist} />
      {(s.pieces.length > 0 || s.terms.length > 0) && (
        <section className="feed-section">
          {s.pieces.length > 0 && (
            <p className="hint" style={{ margin: 0 }}>
              <strong>Pieces:</strong> {s.pieces.join(", ")}
            </p>
          )}
          {s.terms.length > 0 && (
            <p className="hint" style={{ margin: "4px 0 0" }}>
              <strong>Terms:</strong> {s.terms.join(", ")}
            </p>
          )}
        </section>
      )}

      <section className="feed-section">
        <div className="feed-section-head">
          <h2>Transcript</h2>
          <button className="text-btn" onClick={() => setShowTranscript((v) => !v)}>
            {showTranscript ? "Hide" : "Show"}
          </button>
        </div>
        {showTranscript &&
          (lesson.segments.length > 0 ? (
            <div style={{ display: "grid", gap: 6 }}>
              {lesson.segments.map((seg, i) => (
                <p key={i} style={{ margin: 0, fontSize: "0.85rem" }}>
                  {seg.speaker && <span className="hint">{seg.speaker}: </span>}
                  {seg.text}
                </p>
              ))}
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: "0.85rem", whiteSpace: "pre-wrap" }}>
              {s.corrected_transcript}
            </p>
          ))}
      </section>
    </div>
  );
}
