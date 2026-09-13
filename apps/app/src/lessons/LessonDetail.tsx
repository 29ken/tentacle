/**
 * One lesson. A sticky player replays the recording; the AI summary (headline ·
 * what was covered · teacher feedback · homework · pieces / terms) and the full
 * speaker-labelled transcript sit under a Summary / Transcript switch. Tapping a
 * transcript line jumps the audio to that moment, and the line that's playing is
 * highlighted — "tap a note, hear that moment". Homework items tick off and
 * carry a tempo / measures badge parsed from the teacher's instruction.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLessons, type Lesson } from "../state/lessons.ts";
import { ViolinIcon } from "../ui/icons.tsx";
import { useLessonAudioUrl } from "./useLessonAudio.ts";
import { LessonPlayer } from "./LessonPlayer.tsx";
import { parseHomework } from "./homework.ts";
import { buildRows } from "./transcriptRows.ts";
import { appLocale } from "../i18n.ts";
import { useTf } from "../i18n.ts";

function fmtDuration(s: number): string {
  // Round FIRST so 119.7s is "2m 0s", never the impossible "1m 60s".
  const total = Math.max(0, Math.round(s));
  const m = Math.floor(total / 60);
  const sec = total % 60;
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

function fmtStamp(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/** Index of the row currently playing: the last one that has started. */
function activeRow(rows: { start_s: number }[], t: number): number {
  let idx = -1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].start_s <= t + 0.15) idx = i;
    else break;
  }
  return idx;
}

/** A stable hue per speaker for the avatar dot (Person A, B, C…). */
function speakerHue(index: number): number {
  const hues = [205, 12, 130, 268, 45, 320];
  return hues[((index % hues.length) + hues.length) % hues.length];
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
  const tf = useTf();
  const remove = useLessons((s) => s.remove);
  const rename = useLessons((s) => s.rename);
  const [tab, setTab] = useState<"summary" | "transcript">("summary");
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const segRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // When set, playback pauses at this time — tapping a "playing" row replays
  // JUST that passage instead of running to the end of the lesson.
  const clipEndRef = useRef<number | null>(null);
  const audioUrl = useLessonAudioUrl(lesson.id);
  // The stored duration ends at the last utterance; the audio itself is the
  // only witness to a playing tail after it (very common — the student plays
  // out the lesson), so the real duration unlocks the trailing 🎻 row.
  const [audioDuration, setAudioDuration] = useState(0);
  // The title edit is held here until it is finished. `rename` re-serialises the
  // WHOLE lesson list — every transcript with it — to localStorage and to the
  // durable mirror file (state/lessons save()), so a rename per keystroke rewrote
  // megabytes per character typed. Commit on blur or Enter, like every other
  // rename in the app; null means "not being edited".
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const titleDraftRef = useRef<string | null>(null);
  titleDraftRef.current = titleDraft;
  const s = lesson.summary;
  const segments = lesson.segments;

  // Speech rows labelled Person A/B/C + instrument-playing rows synthesized
  // from the gaps between utterances (see transcriptRows).
  const rows = useMemo(
    () => buildRows(segments, Math.max(lesson.durationS, audioDuration)),
    [segments, lesson.durationS, audioDuration],
  );
  const anyLabels = useMemo(
    () => rows.some((r) => r.kind === "speech" && r.speakerLabel !== ""),
    [rows],
  );

  const commitTitle = useCallback(() => {
    const draft = titleDraftRef.current;
    if (draft === null) return;
    titleDraftRef.current = null;
    setTitleDraft(null);
    rename(lesson.id, draft);
  }, [lesson.id, rename]);

  // Leaving must not lose the edit: the ← button blurs the input on its way out,
  // but a left-edge swipe-back unmounts this view without ever blurring it.
  useEffect(() => commitTitle, [commitTitle]);

  const activeIndex = useMemo(
    () => (audioUrl && playing ? activeRow(rows, currentTime) : -1),
    [audioUrl, playing, rows, currentTime],
  );

  // Keep the line that's playing in view while it plays (never fights manual
  // scroll on a paused recording).
  useEffect(() => {
    if (tab !== "transcript" || activeIndex < 0 || !playing) return;
    segRefs.current[activeIndex]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex, tab, playing]);

  // Stable identities: LessonPlayer re-attaches its <audio> listeners whenever
  // these change, so they must not be recreated per render.
  const onTime = useCallback((t: number) => {
    setCurrentTime(t);
    const end = clipEndRef.current;
    if (end !== null && t >= end) {
      clipEndRef.current = null;
      audioRef.current?.pause();
    }
  }, []);

  // A deliberate scrub/skip cancels any "stop at the end of this passage" clip
  // — a plain seek must never mysteriously pause playback later.
  const onManualSeek = useCallback(() => {
    clipEndRef.current = null;
  }, []);

  function seekTo(t: number, stopAt: number | null = null) {
    const a = audioRef.current;
    if (!a) return;
    clipEndRef.current = stopAt;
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
            // A native dialog never enters the DOM the live translator watches, so the
            // question is looked up here; the dictionaries already carry it.
            if (window.confirm(tf("Delete this lesson?", {}))) {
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
          value={titleDraft ?? lesson.title}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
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
          {new Date(lesson.createdAt).toLocaleDateString(appLocale())} · {fmtDuration(lesson.durationS)}
          {lesson.languages.length ? ` · ${lesson.languages.join(", ")}` : ""}
        </p>
      </section>

      {audioUrl && (
        <LessonPlayer
          url={audioUrl}
          audioRef={audioRef}
          onTime={onTime}
          onPlayingChange={setPlaying}
          onManualSeek={onManualSeek}
          onDuration={setAudioDuration}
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
          {rows.length > 0 ? (
            <div style={{ display: "grid", gap: 4 }}>
              {audioUrl && (
                <p className="hint" style={{ margin: "0 0 6px", fontSize: "0.78rem" }}>
                  Tap any line to jump the recording there — a 🎻 row replays just that passage.
                </p>
              )}
              {rows.map((row, i) => {
                const isActive = i === activeIndex;
                const rowStyle = {
                  display: "grid",
                  gap: 2,
                  textAlign: "left" as const,
                  border: "none",
                  borderLeft: isActive ? "2px solid var(--accent)" : "2px solid transparent",
                  background: isActive
                    ? "color-mix(in srgb, var(--accent) 12%, transparent)"
                    : "none",
                  color: "inherit",
                  padding: "6px 8px",
                  borderRadius: 6,
                  cursor: audioUrl ? "pointer" : "default",
                };
                if (row.kind === "playing") {
                  return (
                    <button
                      key={i}
                      ref={(el) => (segRefs.current[i] = el)}
                      onClick={() => audioUrl && seekTo(row.start_s, row.end_s)}
                      disabled={!audioUrl}
                      aria-label={tf("Replay the playing at {at}, {length}", { at: fmtStamp(row.start_s), length: fmtDuration(row.end_s - row.start_s) })}
                      style={rowStyle}
                    >
                      <span
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: "8px 12px",
                          borderRadius: 12,
                          background: "color-mix(in srgb, var(--accent) 8%, transparent)",
                          border: "1px solid color-mix(in srgb, var(--accent) 25%, transparent)",
                          fontSize: "0.85rem",
                        }}
                      >
                        <ViolinIcon size={16} style={{ flex: "none" }} />
                        <span style={{ fontWeight: 600 }}>Playing</span>
                        <span className="mono hint" style={{ margin: 0, fontSize: "0.72rem" }}>
                          {fmtStamp(row.start_s)} · {fmtDuration(row.end_s - row.start_s)}
                        </span>
                      </span>
                    </button>
                  );
                }
                // With ANY diarization, every speech row uses the header
                // layout (label — or just the stamp — above indented text) so
                // partially-labelled transcripts don't mix two designs.
                const header = row.speakerLabel !== "" || anyLabels;
                return (
                  <button
                    key={i}
                    ref={(el) => (segRefs.current[i] = el)}
                    onClick={() => audioUrl && seekTo(row.start_s)}
                    disabled={!audioUrl}
                    style={rowStyle}
                  >
                    {header && (
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {row.speakerLabel !== "" && (
                          <>
                            <span
                              aria-hidden="true"
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: "50%",
                                background: `hsl(${speakerHue(row.speakerIndex)} 55% 50%)`,
                                flex: "0 0 auto",
                              }}
                            />
                            <span style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                              {row.speakerLabel}
                            </span>
                          </>
                        )}
                        <span className="mono hint" style={{ margin: 0, fontSize: "0.72rem" }}>
                          {fmtStamp(row.start_s)}
                        </span>
                      </span>
                    )}
                    <span
                      style={{
                        display: "grid",
                        gridTemplateColumns: header ? "1fr" : "auto 1fr",
                        gap: 8,
                        fontSize: "0.85rem",
                        paddingLeft: header ? 16 : 0,
                      }}
                    >
                      {!header && (
                        <span
                          className="mono hint"
                          style={{ margin: 0, fontSize: "0.72rem", paddingTop: 2, opacity: 0.7 }}
                        >
                          {fmtStamp(row.start_s)}
                        </span>
                      )}
                      <span>{row.text}</span>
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
