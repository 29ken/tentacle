/**
 * One lesson. A sticky player replays the recording; the AI summary (headline ·
 * what was covered · teacher feedback · homework · pieces / terms) and the full
 * speaker-labelled transcript sit under a Summary / Transcript switch. Tapping a
 * transcript line jumps the audio to that moment, and the line that's playing is
 * highlighted — "tap a note, hear that moment". Homework items tick off and
 * carry a tempo / measures badge parsed from the teacher's instruction.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useLessons, type Lesson } from "../state/lessons.ts";
import { useLessonAudioUrl } from "./useLessonAudio.ts";
import { LessonPlayer } from "./LessonPlayer.tsx";
import { parseHomework } from "./homework.ts";

function fmtDuration(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

function fmtStamp(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/** Index of the segment currently playing: the last one that has started. */
function activeSegment(segments: { start_s: number }[], t: number): number {
  let idx = -1;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].start_s <= t + 0.15) idx = i;
    else break;
  }
  return idx;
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

function HomeworkList({ lesson }: { lesson: Lesson }) {
  const toggleHomework = useLessons((s) => s.toggleHomework);
  const items = lesson.summary.practice_checklist;
  if (items.length === 0) return null;
  const done = new Set(lesson.homeworkDone ?? []);

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Homework</h2>
        <span className="hint" style={{ margin: 0, fontSize: "0.8rem" }}>
          {done.size}/{items.length} done
        </span>
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        {items.map((it, i) => {
          const checked = done.has(i);
          const hint = parseHomework(it);
          return (
            <button
              key={i}
              onClick={() => toggleHomework(lesson.id, i)}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "flex-start",
                textAlign: "left",
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
                color: "inherit",
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  flex: "0 0 auto",
                  width: 20,
                  height: 20,
                  marginTop: 1,
                  borderRadius: 6,
                  border: checked ? "none" : "2px solid var(--muted)",
                  background: checked ? "var(--accent)" : "transparent",
                  color: "#fff",
                  display: "grid",
                  placeItems: "center",
                  fontSize: "0.8rem",
                  lineHeight: 1,
                }}
              >
                {checked ? "✓" : ""}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span
                  style={{
                    fontSize: "0.9rem",
                    opacity: checked ? 0.55 : 1,
                    textDecoration: checked ? "line-through" : "none",
                  }}
                >
                  {it}
                </span>
                {(hint.measures || hint.bpm) && (
                  <span style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                    {hint.measures && (
                      <span className="chip" style={{ fontSize: "0.7rem", pointerEvents: "none" }}>
                        mm. {hint.measures}
                      </span>
                    )}
                    {hint.bpm && (
                      <span className="chip" style={{ fontSize: "0.7rem", pointerEvents: "none" }}>
                        {hint.bpm} BPM
                      </span>
                    )}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function LessonDetail({ lesson, onBack }: { lesson: Lesson; onBack: () => void }) {
  const remove = useLessons((s) => s.remove);
  const rename = useLessons((s) => s.rename);
  const [tab, setTab] = useState<"summary" | "transcript">("summary");
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const segRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const audioUrl = useLessonAudioUrl(lesson.id);
  const s = lesson.summary;
  const segments = lesson.segments;

  const activeIndex = useMemo(
    () => (audioUrl && playing ? activeSegment(segments, currentTime) : -1),
    [audioUrl, playing, segments, currentTime],
  );

  // Keep the line that's playing in view while it plays (never fights manual
  // scroll on a paused recording).
  useEffect(() => {
    if (tab !== "transcript" || activeIndex < 0 || !playing) return;
    segRefs.current[activeIndex]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex, tab, playing]);

  function seekTo(t: number) {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = t;
    setCurrentTime(t);
    void a.play();
  }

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
      </section>

      {audioUrl && (
        <LessonPlayer
          url={audioUrl}
          audioRef={audioRef}
          onTime={setCurrentTime}
          onPlayingChange={setPlaying}
          fallbackDuration={lesson.durationS}
        />
      )}

      {/* Summary / Transcript switch */}
      <div style={{ display: "flex", gap: 6 }}>
        {(["summary", "transcript"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={tab === t ? "chip chip-active" : "chip"}
            style={{ flex: 1, textTransform: "capitalize" }}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "summary" ? (
        <>
          {s.headline && (
            <section className="feed-section">
              <p style={{ margin: 0, fontSize: "0.95rem" }}>{s.headline}</p>
            </section>
          )}
          <Section title="What was covered" items={s.topics} />
          <Section title="Teacher feedback" items={s.teacher_feedback} />
          <HomeworkList lesson={lesson} />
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
        </>
      ) : (
        <section className="feed-section">
          {segments.length > 0 ? (
            <div style={{ display: "grid", gap: 2 }}>
              {audioUrl && (
                <p className="hint" style={{ margin: "0 0 6px", fontSize: "0.78rem" }}>
                  Tap any line to jump the recording there.
                </p>
              )}
              {segments.map((seg, i) => {
                const isActive = i === activeIndex;
                return (
                  <button
                    key={i}
                    ref={(el) => (segRefs.current[i] = el)}
                    onClick={() => audioUrl && seekTo(seg.start_s)}
                    disabled={!audioUrl}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "auto 1fr",
                      gap: 8,
                      alignItems: "start",
                      textAlign: "left",
                      border: "none",
                      borderLeft: isActive ? "2px solid var(--accent)" : "2px solid transparent",
                      background: isActive ? "color-mix(in srgb, var(--accent) 12%, transparent)" : "none",
                      color: "inherit",
                      padding: "6px 8px",
                      borderRadius: 6,
                      cursor: audioUrl ? "pointer" : "default",
                    }}
                  >
                    <span
                      className="mono hint"
                      style={{ margin: 0, fontSize: "0.72rem", paddingTop: 2, opacity: 0.7 }}
                    >
                      {fmtStamp(seg.start_s)}
                    </span>
                    <span style={{ fontSize: "0.85rem" }}>
                      {seg.speaker && <span className="hint">{seg.speaker}: </span>}
                      {seg.text}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: "0.85rem", whiteSpace: "pre-wrap" }}>
              {s.corrected_transcript}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
