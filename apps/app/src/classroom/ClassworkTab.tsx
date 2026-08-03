/**
 * The Classwork tab — where the work lives, organised like Google Classroom:
 * a "+ Create" bar for the teacher (assignment or topic), then the assignments
 * grouped under the teacher's topic headings (untopiced work on top).
 *
 * An assignment that sets a piece is turned in by PLAYING it and submitting the
 * take — the recording and the grade it earned go to the teacher together. Only
 * an assignment with nothing to grade ("practise scales 20 minutes") still has a
 * checkbox; the server refuses the tick on the rest.
 */
import { useEffect, useRef, useState } from "react";
import {
  assignmentPieces,
  community,
  pieceKey,
  playedPieceKeys,
  requiresRecording,
  type Assignment,
  type AssignmentPiece,
  type AssignmentProgress,
  type AssignmentSubmission,
  type ClassTopic,
  type ClassroomDetail,
} from "../api/community.ts";
import { armHomework } from "./homeworkReporter.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { timeAgo } from "../community/timeago.ts";
import { PiecePicker } from "./PiecePicker.tsx";
import { ClassAvatar, NoteIcon, localToday } from "./shared.tsx";

/** Rebuild the LibraryScore an attached assignment piece references, so tapping it
 *  opens the same notation view as the Library tab (mirrors repertoireToScore). */
function pieceToScore(piece: AssignmentPiece): LibraryScore {
  return {
    uid: `${piece.source}:${piece.ext_id}`,
    source: piece.source,
    ext_id: piece.ext_id,
    title: piece.title,
    composer: piece.composer,
    instrument: piece.instrument,
    kind: piece.kind === "external" ? "external" : piece.kind === "pdf" ? "pdf" : "musicxml",
    musicxml_url: piece.musicxml_url,
  };
}

/** Map a Library search result into the reference we attach to an assignment. */
function scoreToPiece(score: LibraryScore): AssignmentPiece {
  return {
    source: score.source,
    ext_id: score.ext_id,
    title: score.title,
    composer: score.composer ?? null,
    instrument: score.instrument ?? null,
    kind: score.kind ?? "musicxml",
    musicxml_url: score.musicxml_url,
  };
}

/** How many pieces one assignment may set — mirrors the server's MAX_ASSIGN_PIECES,
 *  so the composer stops adding before a post can be refused. */
const MAX_ASSIGNMENT_PIECES = 12;

export function ClassworkTab({
  token,
  cls,
  isTeacher,
  onChanged,
  onPlayScore,
}: {
  token: string;
  cls: ClassroomDetail;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
}) {
  // Which composer the teacher's "+ Create" bar has open, if any.
  const [creating, setCreating] = useState<"assignment" | "topic" | null>(null);

  const topics = cls.topics ?? [];
  const topicIds = new Set(topics.map((t) => t.id));
  // Group the (already newest-first) assignments under their topics. Work whose
  // topic no longer exists (or predates topics) reads as "no topic", which shows
  // first, without a heading — Google Classroom's arrangement.
  const byTopic = new Map<number | null, Assignment[]>();
  for (const a of cls.assignments) {
    const key = a.topic_id != null && topicIds.has(a.topic_id) ? a.topic_id : null;
    const bucket = byTopic.get(key);
    if (bucket) bucket.push(a);
    else byTopic.set(key, [a]);
  }

  const renderCards = (list: Assignment[]) =>
    list.map((a) => (
      <AssignmentCard
        key={a.id}
        assignment={a}
        classId={cls.id}
        token={token}
        isTeacher={isTeacher}
        onPlayScore={onPlayScore}
        onChanged={onChanged}
        onDoneToggled={(done) =>
          onChanged({
            ...cls,
            assignments: cls.assignments.map((x) =>
              x.id === a.id ? { ...x, done, done_count: x.done_count + (done ? 1 : -1) } : x,
            ),
          })
        }
      />
    ));

  const untopiced = byTopic.get(null) ?? [];

  return (
    <>
      {isTeacher && (
        <div className="panel">
          <div className="row" style={{ gap: 8 }}>
            <button
              className={creating === "assignment" ? "text-btn" : "primary"}
              onClick={() => setCreating(creating === "assignment" ? null : "assignment")}
            >
              + Assignment
            </button>
            <button
              className="text-btn"
              onClick={() => setCreating(creating === "topic" ? null : "topic")}
            >
              + Topic
            </button>
          </div>
          {creating === "topic" && (
            <TopicComposer
              token={token}
              classId={cls.id}
              onPosted={(updated) => {
                onChanged(updated);
                setCreating(null);
              }}
            />
          )}
        </div>
      )}
      {isTeacher && creating === "assignment" && (
        <AssignmentComposer
          token={token}
          classId={cls.id}
          topics={topics}
          onPosted={(updated) => {
            onChanged(updated);
            setCreating(null);
          }}
        />
      )}

      {cls.assignments.length === 0 && (
        <div className="panel">
          <p className="hint" style={{ margin: 0 }}>
            {isTeacher
              ? "No classwork yet — post the first assignment above."
              : "No classwork yet. Check back soon!"}
          </p>
        </div>
      )}

      {untopiced.length > 0 && <div className="panel">{renderCards(untopiced)}</div>}

      {topics.map((topic) => {
        const list = byTopic.get(topic.id) ?? [];
        // A topic with nothing under it is a heading the teacher is still filling
        // in — show it to them (so it can be managed away), never to students.
        if (list.length === 0 && !isTeacher) return null;
        return (
          <div className="panel" key={topic.id}>
            <TopicHeader
              token={token}
              classId={cls.id}
              topic={topic}
              isTeacher={isTeacher}
              onChanged={onChanged}
            />
            {list.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>
                Nothing under this topic yet.
              </p>
            ) : (
              renderCards(list)
            )}
          </div>
        );
      })}
    </>
  );
}

/** A topic's heading row; the teacher can remove the heading (its assignments
 *  survive and fall back to "no topic"), with a second tap to confirm. */
function TopicHeader({
  token,
  classId,
  topic,
  isTeacher,
  onChanged,
}: {
  token: string;
  classId: number;
  topic: ClassTopic;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      onChanged(await community.deleteTopic(token, classId, topic.id));
    } catch {
      setBusy(false);
      setConfirming(false);
    }
  };
  return (
    <div className="row topic-head">
      <strong className="topic-name">{topic.name}</strong>
      {isTeacher &&
        (confirming ? (
          <span className="row" style={{ gap: 8 }}>
            <span className="hint" style={{ margin: 0 }}>
              Remove the heading? Its work stays.
            </span>
            <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </button>
            <button className="text-btn danger" onClick={remove} disabled={busy}>
              {busy ? "…" : "Remove"}
            </button>
          </span>
        ) : (
          <button className="text-btn danger" onClick={() => setConfirming(true)}>
            Remove
          </button>
        ))}
    </div>
  );
}

/** The teacher's "add a topic" inline form. */
function TopicComposer({
  token,
  classId,
  onPosted,
}: {
  token: string;
  classId: number;
  onPosted: (updated: ClassroomDetail) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      onPosted(await community.addTopic(token, classId, name.trim()));
      setName("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ marginTop: 10 }}>
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Topic name (e.g. Scales, Week 3)"
        maxLength={60}
      />
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end", marginTop: 6 }}>
        <button className="primary" disabled={busy || !name.trim()} onClick={post}>
          {busy ? "…" : "Add topic"}
        </button>
      </div>
    </div>
  );
}

/** Teacher's "post an assignment" form — a titled card with labelled fields and
 *  the Library pieces you attach (not type), echoing Google Classroom's composer.
 *  One assignment can set several pieces: a scale, an etude, the repertoire. */
function AssignmentComposer({
  token,
  classId,
  topics,
  onPosted,
}: {
  token: string;
  classId: number;
  topics: ClassTopic[];
  onPosted: (updated: ClassroomDetail) => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pieces, setPieces] = useState<LibraryScore[]>([]);
  const [picking, setPicking] = useState(false);
  const [due, setDue] = useState("");
  const [topicId, setTopicId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Tapping a search result adds it, or takes it back off if it's already on. */
  const togglePiece = (score: LibraryScore) =>
    setPieces((prev) =>
      prev.some((p) => p.uid === score.uid)
        ? prev.filter((p) => p.uid !== score.uid)
        : prev.length >= MAX_ASSIGNMENT_PIECES
          ? prev
          : [...prev, score],
    );

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await community.addAssignment(token, classId, {
        title: title.trim(),
        body: body.trim(),
        pieces: pieces.map(scoreToPiece),
        due_at: due || null,
        topic_id: topicId,
      });
      setTitle("");
      setBody("");
      setPieces([]);
      setDue("");
      setTopicId(null);
      onPosted(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <div className="composer-head">
        <span className="composer-rail" aria-hidden="true" />
        <strong>New assignment</strong>
      </div>

      <label className="composer-field">
        <span className="composer-label">Title</span>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Practise the Minuet"
          maxLength={120}
        />
      </label>

      <label className="composer-field">
        <span className="composer-label">Instructions (optional)</span>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Add details, goals, or what to focus on"
          rows={3}
          maxLength={2000}
        />
      </label>

      <div className="composer-field">
        <span className="composer-label">Pieces to practise (optional)</span>
        {pieces.map((piece) => (
          <div className="composer-attachment" key={piece.uid}>
            <span className="composer-attachment-icon" aria-hidden="true">
              <NoteIcon />
            </span>
            <span className="composer-attachment-text">
              <span className="composer-attachment-title">{piece.title}</span>
              <span className="composer-attachment-sub">
                {[piece.composer, piece.instrument].filter(Boolean).join(" · ") || "From the Library"}
              </span>
            </span>
            <button
              className="composer-attachment-remove"
              onClick={() => togglePiece(piece)}
              aria-label={`Remove ${piece.title}`}
            >
              ✕
            </button>
          </div>
        ))}
        {pieces.length < MAX_ASSIGNMENT_PIECES && (
          <button className="composer-attach" onClick={() => setPicking(true)}>
            <NoteIcon size={20} />
            <span>
              {pieces.length === 0
                ? "Attach a piece from the Library"
                : "Attach another piece"}
            </span>
          </button>
        )}
      </div>

      {topics.length > 0 && (
        <label className="composer-field">
          <span className="composer-label">Topic</span>
          <select
            value={topicId ?? ""}
            onChange={(e) => setTopicId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">No topic</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="composer-field composer-field-due">
        <span className="composer-label">Due date (optional)</span>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>

      {error && <p className="form-error">{error}</p>}
      <div className="composer-actions">
        <button className="primary" disabled={busy || !title.trim()} onClick={post}>
          {busy ? "Posting…" : "Post assignment"}
        </button>
      </div>

      {picking && (
        <PiecePicker
          attached={pieces.map((p) => p.uid)}
          max={MAX_ASSIGNMENT_PIECES}
          onToggle={togglePiece}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

function AssignmentCard({
  assignment,
  classId,
  token,
  isTeacher,
  onChanged,
  onDoneToggled,
  onPlayScore,
}: {
  assignment: Assignment;
  classId: number;
  token: string;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  onDoneToggled: (done: boolean) => void;
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const pieces = assignmentPieces(assignment);
  const playedKeys = playedPieceKeys(assignment);
  // With a piece set, turning in means submitting a graded take from the play
  // view — there is no box to tick (and the server would refuse one).
  const byRecording = requiresRecording(assignment);
  // Past-due and not handed in: Google Classroom's "Missing".
  const missing =
    !isTeacher &&
    assignment.due_at != null &&
    assignment.due_at < localToday() &&
    (byRecording ? !assignment.submitted : !assignment.done);

  const toggleDone = async () => {
    if (busy) return;
    setBusy(true);
    const next = !assignment.done;
    onDoneToggled(next); // optimistic
    try {
      await community.setAssignmentDone(token, classId, assignment.id, next);
    } catch {
      onDoneToggled(!next); // revert
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await community.deleteAssignment(token, classId, assignment.id);
      onChanged(updated);
    } catch {
      setBusy(false);
    }
  };

  return (
    <div className="assignment-card">
      <div className="assignment-row">
        {!isTeacher && !byRecording && (
          <input
            type="checkbox"
            className="assignment-check"
            checked={assignment.done}
            onChange={toggleDone}
            disabled={busy}
            aria-label={
              assignment.done
                ? `Mark "${assignment.title}" not done`
                : `Mark "${assignment.title}" done`
            }
          />
        )}
        <div className="assignment-main">
          <span className="assignment-title">{assignment.title}</span>
          {assignment.body && <p className="assignment-body">{assignment.body}</p>}

          {pieces.length > 0 ? (
            pieces.map((piece) => {
              const played = playedKeys.has(pieceKey(piece));
              return (
                <button
                  className="assignment-piece"
                  key={pieceKey(piece)}
                  onClick={() => {
                    // Arm the verified-homework reporter so the graded run that's
                    // about to happen is filed against this assignment AND this
                    // piece. Teachers previewing their own assignment shouldn't
                    // count as a turn-in.
                    if (!isTeacher) armHomework(classId, assignment, piece);
                    onPlayScore(pieceToScore(piece), "live");
                  }}
                  aria-label={`Open sheet music for ${piece.title}`}
                >
                  <span className="assignment-piece-icon" aria-hidden="true">
                    <NoteIcon />
                  </span>
                  <span className="assignment-piece-text">
                    <span className="assignment-piece-title">{piece.title}</span>
                    <span className="assignment-piece-sub">
                      {[piece.composer, piece.instrument].filter(Boolean).join(" · ") ||
                        "Tap to open & play along"}
                    </span>
                  </span>
                  {/* Per piece, so a multi-piece assignment shows what's left. */}
                  {!isTeacher && played && (
                    <span className="assignment-piece-done" aria-label="Played">
                      ✓
                    </span>
                  )}
                  <span className="assignment-piece-go" aria-hidden="true">
                    ›
                  </span>
                </button>
              );
            })
          ) : (
            assignment.piece_title && (
              <span className="assignment-piece assignment-piece-static">
                <span className="assignment-piece-icon" aria-hidden="true">
                  <NoteIcon />
                </span>
                <span className="assignment-piece-text">
                  <span className="assignment-piece-title">{assignment.piece_title}</span>
                </span>
              </span>
            )
          )}

          <span className="assignment-meta hint">
            {assignment.due_at && <span className="chip">Due {assignment.due_at}</span>}
            {missing && <span className="chip chip-missing">Missing</span>}
            {/* Turned in: the take AND its grade are with the teacher. */}
            {!isTeacher && byRecording && assignment.submitted && (
              <span className="chip">
                ✓ Turned in
                {assignment.submitted_best != null &&
                  ` · ${Math.round(assignment.submitted_best)}`}
              </span>
            )}
            {!isTeacher && assignment.verified && (
              <span className="chip">
                {/* With several pieces set, say how many are behind you. */}
                {pieces.length > 1
                  ? `✓ Played ${playedKeys.size}/${pieces.length}`
                  : "✓ Played"}
                {assignment.best_score != null && ` · best ${Math.round(assignment.best_score)}`}
              </span>
            )}
            {isTeacher ? (
              <button
                className="text-btn"
                onClick={() => setShowProgress((v) => !v)}
                aria-expanded={showProgress}
              >
                {byRecording
                  ? `${assignment.submitted_count ?? 0} turned in · ${assignment.verified_count ?? 0} practising`
                  : `${assignment.done_count} turned in`}{" "}
                {showProgress ? "▴" : "▾"}
              </button>
            ) : (
              <span>{timeAgo(assignment.created_at)}</span>
            )}
          </span>
          {/* Say what turning this in takes, so the missing checkbox reads as a
              different flow rather than a broken one. */}
          {!isTeacher && byRecording && !assignment.submitted && (
            <span className="hint" style={{ display: "block", marginTop: 2 }}>
              {assignment.verified
                ? "Play it again and turn in the take to hand this in."
                : "Open the piece, play it, then turn in the take you want graded."}
            </span>
          )}

          {isTeacher && showProgress && (
            <ProgressPanel token={token} classId={classId} assignmentId={assignment.id} />
          )}
        </div>
        {isTeacher && (
          <button className="text-btn danger" onClick={remove} disabled={busy} aria-label="Delete">
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

/** One turned-in take in the teacher's roster: the score it earned and a player
 *  for the recording behind it. The audio needs the auth header, so it's fetched
 *  as a blob on demand (never on expand — a class of takes is a lot of audio)
 *  and the object URL is revoked when the row goes away. */
function SubmittedTake({
  token,
  classId,
  assignmentId,
  take,
  showPiece,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  take: AssignmentSubmission;
  showPiece: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Held in a ref as well so unmount can revoke it without reading state.
  const urlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const load = async () => {
    if (url || loading) return;
    setLoading(true);
    setError(null);
    try {
      const objectUrl = await community.submissionAudio(token, classId, assignmentId, take.id);
      urlRef.current = objectUrl;
      setUrl(objectUrl);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ padding: "2px 0 2px 36px" }}>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span className="mono">{Math.round(take.score)}</span>
        <span className="hint" style={{ margin: 0 }}>
          {[
            showPiece && take.piece_title,
            take.notes_total ? `${take.notes_hit ?? 0}/${take.notes_total} notes` : null,
            timeAgo(take.submitted_at),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {!take.has_audio ? (
          <span className="hint" style={{ margin: 0 }}>
            recording no longer stored
          </span>
        ) : url ? null : (
          <button className="text-btn" onClick={() => void load()} disabled={loading}>
            {loading ? "Loading…" : "▶ Listen"}
          </button>
        )}
      </div>
      {url && <audio controls src={url} style={{ width: "100%", marginTop: 4 }} />}
      {error && <p className="status-bad">{error}</p>}
    </div>
  );
}

/** Teacher-only drill-down under an assignment: who TURNED IN a take (each one's
 *  score, with a player for the recording that earned it), who has only been
 *  practising, and who hasn't started — fetched on expand so the class view
 *  stays one request. */
function ProgressPanel({
  token,
  classId,
  assignmentId,
}: {
  token: string;
  classId: number;
  assignmentId: number;
}) {
  const [progress, setProgress] = useState<AssignmentProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    community
      .assignmentProgress(token, classId, assignmentId)
      .then((p) => !cancelled && setProgress(p))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, classId, assignmentId]);

  if (error) {
    return (
      <p className="hint" style={{ margin: "6px 0 0" }}>
        {error}
      </p>
    );
  }
  if (!progress) {
    return (
      <p className="hint" style={{ margin: "6px 0 0" }}>
        Loading…
      </p>
    );
  }
  if (progress.students.length === 0) {
    return (
      <p className="hint" style={{ margin: "6px 0 0" }}>
        No students in this class yet.
      </p>
    );
  }
  // Several pieces set? Then "verified" is a fraction, not a yes/no — show how
  // far through the set each student is.
  const total = progress.assignment.pieces_total ?? 0;
  return (
    <div style={{ marginTop: 6 }}>
      {progress.students.map((s) => {
        const takes = s.submissions ?? [];
        return (
          <div key={s.user.username}>
            <div className="row" style={{ gap: 8, alignItems: "center", padding: "4px 0" }}>
              <ClassAvatar name={s.user.display_name} size={28} url={s.user.avatar} />
              <span className="post-names" style={{ flex: 1, minWidth: 0 }}>
                <span className="post-display">{s.user.display_name}</span>
                <span className="post-handle mono">
                  {takes.length > 0
                    ? `Turned in ${takes.length} take${takes.length > 1 ? "s" : ""} · best ${Math.round(
                        s.submitted_best ?? 0,
                      )}`
                    : s.verified
                      ? `Practising — played ${s.attempts}×, best ${Math.round(s.best_score ?? 0)}`
                      : s.done
                        ? "Marked done"
                        : "Not started"}
                </span>
              </span>
              {takes.length > 0 ? (
                <span
                  className="chip"
                  style={{
                    background: "var(--accent-community)",
                    color: "#fff",
                    borderColor: "transparent",
                  }}
                >
                  {total > 1 ? `✓ ${s.pieces_played ?? 0}/${total} pieces` : "✓ Turned in"}
                </span>
              ) : s.verified ? (
                <span className="chip">Practising</span>
              ) : (
                s.done && <span className="chip">Done</span>
              )}
            </div>
            {/* Each turned-in take: the grade, and the take that earned it. */}
            {takes.map((take) => (
              <SubmittedTake
                key={take.id}
                token={token}
                classId={classId}
                assignmentId={assignmentId}
                take={take}
                showPiece={total > 1}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
