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
  passageLabel,
  pieceKey,
  piecePassage,
  playedPieceKeys,
  requiresRecording,
  isScalePiece,
  SCALE_SOURCE,
  type Assignment,
  type AssignmentPiece,
  type AssignmentProgress,
  type AssignmentSubmission,
  type ClassTopic,
  type ClassroomDetail,
} from "../api/community.ts";
import { armHomework } from "./homeworkReporter.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { usePendingPassage } from "../state/usePendingPassage.ts";
import { FeedbackThread } from "./Feedback.tsx";
import { RecordTurnIn, type TurnedIn } from "./RecordTurnIn.tsx";
import { applyTurnIn } from "./classCardStatus.ts";
import { PartTurnIn } from "./PartTurnIn.tsx";
import { deleteAssignmentWarning } from "./deleteAssignmentCopy.ts";
import { partProblem, postAssignment } from "./postAssignment.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { timeAgo } from "../community/timeago.ts";
import { PiecePicker } from "./PiecePicker.tsx";
import { ClassAvatar, NoteIcon, assignmentProgressKey, localToday } from "./shared.tsx";
import { formatMinutes } from "./studentStats.ts";
import { useTf } from "../i18n.ts";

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

/** Map a Library search result into the reference we attach to an assignment.
 *  A scale is marked as one by its `kind`, since a LibraryScore's own kind only
 *  spans the sheet formats — what identifies it either way is `source`. */
function scoreToPiece(score: LibraryScore): AssignmentPiece {
  return {
    source: score.source,
    ext_id: score.ext_id,
    title: score.title,
    composer: score.composer ?? null,
    instrument: score.instrument ?? null,
    kind: score.source === SCALE_SOURCE ? "scale" : (score.kind ?? "musicxml"),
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
  onOpenScales,
  startComposing,
  onComposeOpened,
}: {
  token: string;
  cls: ClassroomDetail;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Open the Scales tool — where an assigned scale is played and graded. */
  onOpenScales?: () => void;
  /** Arrive with the assignment composer already open (the Stream's "New
   *  assignment" hands the teacher straight into it). */
  startComposing?: boolean;
  /** Told once the composer has been opened, so the request isn't replayed. */
  onComposeOpened?: () => void;
}) {
  // Which composer the teacher's "+ Create" bar has open, if any.
  const [creating, setCreating] = useState<"assignment" | "topic" | null>(
    startComposing && isTeacher ? "assignment" : null,
  );
  useEffect(() => {
    if (startComposing && isTeacher) {
      setCreating("assignment");
      onComposeOpened?.();
    }
  }, [startComposing, isTeacher, onComposeOpened]);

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
        topics={topics}
        onPlayScore={onPlayScore}
        onOpenScales={onOpenScales}
        onChanged={onChanged}
        onDoneToggled={(done) =>
          onChanged({
            ...cls,
            assignments: cls.assignments.map((x) =>
              x.id === a.id ? { ...x, done, done_count: x.done_count + (done ? 1 : -1) } : x,
            ),
          })
        }
        onSubmitted={(res) =>
          onChanged({
            ...cls,
            assignments: cls.assignments.map((x) => (x.id === a.id ? applyTurnIn(x, res) : x)),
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
          onDone={(updated) => {
            if (updated) onChanged(updated);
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
      {/* The teacher's own words: kept out of the DOM translator (community/UserText). */}
      <strong className="topic-name" translate="no">
        {topic.name}
      </strong>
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
/** Posts a new assignment, or — given `editing` — changes one that's already up.
 *  Both go through the same form because they're the same decision; the only
 *  difference is that saving an edit PATCHes, which keeps every attempt and
 *  turned-in take attached to the assignment instead of cascading them away. */
function AssignmentComposer({
  token,
  classId,
  topics,
  editing,
  onDone,
}: {
  token: string;
  classId: number;
  topics: ClassTopic[];
  editing?: Assignment;
  onDone: (updated: ClassroomDetail | null) => void;
}) {
  const tf = useTf();
  const [title, setTitle] = useState(editing?.title ?? "");
  const [body, setBody] = useState(editing?.body ?? "");
  const [pieces, setPieces] = useState<LibraryScore[]>(
    editing ? assignmentPieces(editing).map(pieceToScore) : [],
  );
  // Per-piece passage drafts, keyed by the piece's uid. Kept beside `pieces`
  // (not folded into LibraryScore, which has no such fields) and left in place
  // when a piece is detached — re-attaching it gets the draft back.
  const [passages, setPassages] = useState<Record<string, { from: string; to: string; bpm: string }>>(
    () =>
      editing
        ? Object.fromEntries(
            assignmentPieces(editing).map((p) => [
              pieceKey(p),
              {
                from: p.bars_from != null ? String(p.bars_from) : "",
                to: p.bars_to != null ? String(p.bars_to) : "",
                bpm: p.start_bpm != null ? String(p.start_bpm) : "",
              },
            ]),
          )
        : {},
  );
  const passageDraft = (uid: string) => passages[uid] ?? { from: "", to: "", bpm: "" };
  const setPassageField = (uid: string, field: "from" | "to" | "bpm", value: string) =>
    setPassages((prev) => ({ ...prev, [uid]: { ...passageDraft(uid), [field]: value } }));
  /** Whether this piece can carry a passage at all — a scale has no bar numbers
   *  and a PDF part opens outside the play session's bracket. */
  const canPassage = (score: LibraryScore) =>
    score.source !== SCALE_SOURCE && (score.kind ?? "musicxml") === "musicxml";
  /** The draft parsed into the fields the server takes, or an error string. */
  const parsePassage = (
    score: LibraryScore,
  ): { bars_from: number | null; bars_to: number | null; start_bpm: number | null } | string => {
    const empty = { bars_from: null, bars_to: null, start_bpm: null };
    if (!canPassage(score)) return empty;
    const d = passageDraft(score.uid);
    const from = d.from.trim() === "" ? null : Number(d.from);
    const to = d.to.trim() === "" ? null : Number(d.to);
    const bpm = d.bpm.trim() === "" ? null : Number(d.bpm);
    if ((from == null) !== (to == null))
      return tf("Bars on “{title}” need both a start and an end.", { title: score.title });
    if (from != null && to != null && (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > to))
      return tf("Check the bars on “{title}” — whole numbers, first ≤ last.", { title: score.title });
    if (bpm != null && (!Number.isInteger(bpm) || bpm < 20 || bpm > 300))
      return tf("The starting tempo on “{title}” must be 20–300.", { title: score.title });
    return { bars_from: from, bars_to: to, start_bpm: bpm };
  };
  const [picking, setPicking] = useState(false);
  const [due, setDue] = useState(editing?.due_at ?? "");
  // Ask for a recorded take of something the Library doesn't have. Only offered
  // with nothing attached — with a piece, a take is already how it's turned in.
  const [wantRecording, setWantRecording] = useState(editing?.needs_recording ?? false);
  const [topicId, setTopicId] = useState<number | null>(editing?.topic_id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The teacher's own PDF part — the repertoire the Library can't serve. Chosen
  // here but uploaded AFTER the assignment exists, since it hangs off its id.
  const [part, setPart] = useState<File | null>(null);
  const [dropPart, setDropPart] = useState(false);
  const attached = editing?.attachment ?? null;
  // The assignment THIS composer has already created, when a first Post got as
  // far as the row but no further (the part upload is the half that fails). The
  // form is still on screen and full, so a second tap would otherwise post the
  // week's homework twice — a second card with no sheet music, a second push to
  // every student, and two sets of takes to mark.
  const [postedId, setPostedId] = useState<number | null>(null);
  const target = editing?.id ?? postedId;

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
    // Parse every passage draft first, so a half-typed bracket is a message
    // here and not a bare 422 from the server.
    const withPassages: AssignmentPiece[] = [];
    for (const score of pieces) {
      const parsed = parsePassage(score);
      if (typeof parsed === "string") {
        setError(parsed);
        setBusy(false);
        return;
      }
      withPassages.push({ ...scoreToPiece(score), ...parsed });
    }
    // A row this composer created on an earlier attempt is EDITED rather than
    // posted again — see `postedId`. Tracked here as well as in state because a
    // failure has to know whether the row exists, and state hasn't settled yet.
    let created: number | null = postedId;
    try {
      // The teacher is looking at the whole form, so an edit sends the whole
      // form — the server's "only write what's sent" rule is what protects a
      // caller that deliberately sends a subset, not this one.
      const after = await postAssignment(
        {
          add: (fields) => community.addAssignment(token, classId, fields),
          edit: (assignmentId, fields) =>
            community.editAssignment(token, classId, assignmentId, fields),
          uploadPart: (assignmentId, file) =>
            community.uploadAssignmentPart(token, classId, assignmentId, file, file.name),
          removePart: (assignmentId) =>
            community.removeAssignmentPart(token, classId, assignmentId),
          reread: () => community.getClassroom(token, classId),
        },
        {
          assignmentId: target,
          fields: {
            title: title.trim(),
            body: body.trim(),
            pieces: withPassages,
            due_at: due || null,
            topic_id: topicId,
            needs_recording: pieces.length === 0 && wantRecording,
          },
          part,
          dropPart,
          onPosted: (id) => {
            created = id;
            setPostedId(id);
          },
        },
      );
      if (!editing) {
        setTitle("");
        setBody("");
        setPieces([]);
        setPassages({});
        setDue("");
        setTopicId(null);
        setWantRecording(false);
        setPart(null);
        setDropPart(false);
        setPostedId(null);
      }
      onDone(after);
    } catch (e) {
      const message = (e as Error).message;
      // Say which half failed. The assignment IS posted, and the next tap saves
      // the part onto it rather than posting a second one.
      setError(
        !editing && created != null
          ? tf("The assignment is posted, but its sheet music didn't go up: {message}", { message })
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <div className="composer-head">
        <span className="composer-rail" aria-hidden="true" />
        <strong>{editing ? "Edit assignment" : "New assignment"}</strong>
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
              <span className="composer-attachment-title" translate="no">
                {piece.title}
              </span>
              <span className="composer-attachment-sub">
                {[piece.composer, piece.instrument].filter(Boolean).join(" · ") || "From the Library"}
              </span>
              {/* The passage, all optional: blank = the whole piece at its own
                  tempo. One quiet line, no extra buttons to find. */}
              {canPassage(piece) && (
                <span className="composer-attachment-passage">
                  <span className="composer-passage-group">
                    <span>Bars</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={9999}
                      placeholder="all"
                      value={passageDraft(piece.uid).from}
                      onChange={(e) => setPassageField(piece.uid, "from", e.target.value)}
                      aria-label={tf("First bar of {title}", { title: piece.title })}
                    />
                    <span>to</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={9999}
                      placeholder="all"
                      value={passageDraft(piece.uid).to}
                      onChange={(e) => setPassageField(piece.uid, "to", e.target.value)}
                      aria-label={tf("Last bar of {title}", { title: piece.title })}
                    />
                  </span>
                  <span className="composer-passage-group">
                    <span>start ♩</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={20}
                      max={300}
                      placeholder="—"
                      value={passageDraft(piece.uid).bpm}
                      onChange={(e) => setPassageField(piece.uid, "bpm", e.target.value)}
                      aria-label={tf("Starting tempo for {title}", { title: piece.title })}
                    />
                  </span>
                </span>
              )}
            </span>
            <button
              className="composer-attachment-remove"
              onClick={() => togglePiece(piece)}
              aria-label={tf("Remove {title}", { title: piece.title })}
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
              <option key={t.id} value={t.id} translate="no">
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* The teacher's own part. Offered only with no Library piece attached —
          with one there's already something to play, and two sets of sheet music
          on one assignment is a question nobody wants to answer. */}
      {pieces.length === 0 && (
        <label className="composer-field">
          <span className="composer-label">Sheet music (optional PDF)</span>
          {attached && !dropPart && !part ? (
            <span className="row" style={{ gap: 8, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0 }} translate="no">
                {attached.filename}
              </span>
              <button type="button" className="text-btn" onClick={() => setDropPart(true)}>
                Remove
              </button>
            </span>
          ) : (
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                // Refuse a file the server would refuse, here and now. A 14 MB
                // orchestra scan against its 8 MB ceiling is the everyday case,
                // and finding out only after the assignment had been posted (and
                // pushed to the class) is what made retrying so expensive.
                const problem = partProblem(picked);
                setError(problem);
                if (problem) {
                  e.target.value = ""; // let them pick a smaller one straight away
                  setPart(null);
                  return;
                }
                setPart(picked);
                setDropPart(false);
              }}
            />
          )}
          <span className="hint" style={{ margin: "2px 0 0" }}>
            Your own scan or part, for music the Library doesn&apos;t have. Students
            read it in the app and turn in a recording — nothing can grade a PDF, so
            you listen and set the mark.
          </span>
        </label>
      )}

      {pieces.length === 0 && !part && !attached && (
        <label className="composer-field">
          <span className="row" style={{ gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={wantRecording}
              onChange={(e) => setWantRecording(e.target.checked)}
            />
            <span className="composer-label" style={{ margin: 0 }}>
              Students turn in a recording
            </span>
          </span>
          <span className="hint" style={{ margin: "2px 0 0" }}>
            For work that isn't in the Library — the recital piece, a school part.
            Nothing grades it automatically, so you listen and set the mark.
          </span>
        </label>
      )}

      <label className="composer-field composer-field-due">
        <span className="composer-label">Due date (optional)</span>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>

      {error && <p className="form-error">{error}</p>}
      <div className="composer-actions">
        {editing && (
          <button className="text-btn" onClick={() => onDone(null)} disabled={busy}>
            Cancel
          </button>
        )}
        <button className="primary" disabled={busy || !title.trim()} onClick={post}>
          {/* Once the row exists — posted here, or opened for editing — the
              button saves onto it. It must never offer to post it a second time. */}
          {busy ? "Saving…" : target != null ? "Save changes" : "Post assignment"}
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
  topics,
  onChanged,
  onDoneToggled,
  onSubmitted,
  onPlayScore,
  onOpenScales,
}: {
  assignment: Assignment;
  classId: number;
  token: string;
  isTeacher: boolean;
  /** The class's topics, so the edit form can re-file this assignment. */
  topics: ClassTopic[];
  onChanged: (updated: ClassroomDetail) => void;
  onDoneToggled: (done: boolean) => void;
  /** A take reached the teacher — repaint from what the server recorded. */
  onSubmitted: (result: TurnedIn) => void;
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  onOpenScales?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  // The student's own feedback thread, and the teacher's edit form.
  const [showFeedback, setShowFeedback] = useState(false);
  const [editing, setEditing] = useState(false);
  // Delete is two taps, like every other destructive control in the class: the
  // server cascades every student's turned-in take, mark and feedback thread with
  // the row, there is no undo, and the button sits beside Edit.
  const [confirming, setConfirming] = useState(false);
  const tf = useTf();
  // Ticking a box optimistically and then reverting it looks like the app undid
  // the student's own action; offline the box is simply not available.
  const online = useConnectivity((s) => s.online);
  const pieces = assignmentPieces(assignment);
  const playedKeys = playedPieceKeys(assignment);
  // With a piece set, turning in means submitting a graded take from the play
  // view — there is no box to tick (and the server would refuse one).
  const byRecording = requiresRecording(assignment);
  // Past-due and not handed in: Google Classroom's "Missing". The server now
  // computes this (`due_state`), which is the number that counts — every surface
  // then agrees on it. The local date comparison stays as the fallback for a
  // server that predates the field.
  const missing =
    !isTeacher &&
    (assignment.due_state != null
      ? assignment.due_state === "overdue"
      : assignment.due_at != null &&
        assignment.due_at < localToday() &&
        (byRecording ? !assignment.submitted : !assignment.done));
  // Due soon but not yet late — the nudge before the nag.
  const dueSoon =
    !isTeacher && (assignment.due_state === "today" || assignment.due_state === "soon");
  // A reply the student hasn't opened.
  const hasReply = !isTeacher && (assignment.comments_from_others ?? 0) > 0;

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
      setConfirming(false);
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
            disabled={busy || !online}
            title={online ? undefined : "You're offline — this needs a connection"}
            aria-label={
              assignment.done
                ? tf('Mark "{title}" not done', { title: assignment.title })
                : tf('Mark "{title}" done', { title: assignment.title })
            }
          />
        )}
        <div className="assignment-main">
          <span className="assignment-title" translate="no">
            {assignment.title}
          </span>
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
                    // A scale has no sheet to open — it's generated by the Scales
                    // tool, which is also what grades it, so send them there.
                    if (isScalePiece(piece)) onOpenScales?.();
                    else {
                      // Hand the play session the assigned slice, so the sheet
                      // opens already bracketed to it (teachers previewing get
                      // the same view the student will).
                      const slice = piecePassage(piece);
                      if (slice) usePendingPassage.getState().set(slice);
                      onPlayScore(pieceToScore(piece), "live");
                    }
                  }}
                  aria-label={
                    isScalePiece(piece)
                      ? tf("Practise {title} in Scales", { title: piece.title })
                      : tf("Open sheet music for {title}", { title: piece.title })
                  }
                >
                  <span className="assignment-piece-icon" aria-hidden="true">
                    <NoteIcon />
                  </span>
                  <span className="assignment-piece-text">
                    <span className="assignment-piece-title" translate="no">
                      {piece.title}
                    </span>
                    <span className="assignment-piece-sub">
                      {/* The assigned passage outranks composer/instrument on
                          this line — it's the actual homework. */}
                      {isScalePiece(piece)
                        ? "Tap to practise it in Scales"
                        : passageLabel(piece) ??
                          ([piece.composer, piece.instrument].filter(Boolean).join(" · ") ||
                            "Tap to open & play along")}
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
                  <span className="assignment-piece-title" translate="no">
                    {assignment.piece_title}
                  </span>
                </span>
              </span>
            )
          )}

          <span className="assignment-meta hint">
            {assignment.due_at && (
              <span
                className="chip"
                // Due soon reads warm rather than alarming — the nudge before the
                // "Missing" nag, which is the only thing that goes red.
                style={
                  dueSoon
                    ? { background: "var(--grade-yellow-container)", borderColor: "transparent" }
                    : undefined
                }
              >
                Due {assignment.due_at}
                {assignment.due_state === "today" && " · today"}
              </span>
            )}
            {missing && <span className="chip chip-missing">Missing</span>}
            {/* Turned in: the take AND its grade are with the teacher. */}
            {!isTeacher && byRecording && assignment.submitted && (
              <span className="chip">
                ✓ Turned in
                {assignment.submitted_best != null &&
                  ` · ${Math.round(assignment.submitted_best)}`}
                {/* A hand-marked grade says so, and shows what the engine gave —
                    the student is never left wondering why a number moved. */}
                {assignment.overridden && " ✎"}
              </span>
            )}
            {!isTeacher && assignment.overridden && assignment.engine_best != null && (
              <span className="hint">marked by your teacher (engine gave {Math.round(assignment.engine_best)})</span>
            )}
            {!isTeacher && assignment.late && <span className="chip chip-missing">Turned in late</span>}
            {!isTeacher && assignment.verified && (
              <span className="chip">
                {/* With several pieces set, say how many are behind you. */}
                {pieces.length > 1
                  ? tf("✓ Played {n}/{total}", { n: playedKeys.size, total: pieces.length })
                  : "✓ Played"}
                {assignment.best_score != null && (
                  <>
                    {" · "}
                    {tf("best {n}", { n: Math.round(assignment.best_score) })}
                  </>
                )}
              </span>
            )}
            {isTeacher ? (
              <button
                className="text-btn"
                onClick={() => setShowProgress((v) => !v)}
                aria-expanded={showProgress}
              >
                {byRecording
                  ? tf("{n} turned in · {m} practising", {
                      n: assignment.submitted_count ?? 0,
                      m: assignment.verified_count ?? 0,
                    })
                  : tf("{n} turned in", { n: assignment.done_count })}{" "}
                {showProgress ? "▴" : "▾"}
              </button>
            ) : (
              <span>{timeAgo(assignment.created_at)}</span>
            )}
            {/* The student's private thread with their teacher about this work. */}
            {!isTeacher && (
              <button
                className="text-btn"
                onClick={() => setShowFeedback((v) => !v)}
                aria-expanded={showFeedback}
              >
                {assignment.comment_count
                  ? tf("Feedback ({n})", { n: assignment.comment_count })
                  : "Ask your teacher"}
                {hasReply && " •"}
              </button>
            )}
          </span>
          {/* Say what turning this in takes, so the missing checkbox reads as a
              different flow rather than a broken one. */}
          {!isTeacher && byRecording && !assignment.submitted && !assignment.needs_recording && (
            <span className="hint" style={{ display: "block", marginTop: 2 }}>
              {assignment.verified
                ? "Play it again and turn in the take to hand this in."
                : "Open the piece, play it, then turn in the take you want graded."}
            </span>
          )}

          {/* The teacher's own PDF part: read it, play it, turn in the take.
              Takes precedence over the piece-less recorder below, since there IS
              sheet music here — the scorer just can't read it. */}
          {!isTeacher && assignment.attachment && pieces.length === 0 && (
            <PartTurnIn
              token={token}
              classId={classId}
              assignmentId={assignment.id}
              attachment={assignment.attachment}
              submitted={!!assignment.submitted}
              onTurnedIn={onSubmitted}
            />
          )}

          {/* Nothing to open and nothing to grade: record it here, and the
              teacher listens and sets the mark. */}
          {!isTeacher && assignment.needs_recording && !assignment.attachment && pieces.length === 0 && (
            <>
              {assignment.submitted ? (
                <span className="hint" style={{ display: "block", marginTop: 2 }}>
                  {assignment.submitted_best != null
                    ? tf("Turned in · marked {n}", { n: Math.round(assignment.submitted_best) })
                    : "Turned in — waiting for your teacher to mark it."}
                </span>
              ) : (
                <RecordTurnIn
                  token={token}
                  classId={classId}
                  assignmentId={assignment.id}
                  onTurnedIn={onSubmitted}
                />
              )}
            </>
          )}

          {!isTeacher && showFeedback && (
            <FeedbackThread
              token={token}
              classId={classId}
              assignmentId={assignment.id}
              isTeacher={isTeacher}
              placeholder="Ask about this homework…"
            />
          )}

          {isTeacher && showProgress && (
            <ProgressPanel token={token} classId={classId} assignmentId={assignment.id} />
          )}

          {/* Editing keeps every attempt and turned-in take on the assignment —
              before this, fixing a typo meant delete-and-repost, which took all
              of that with it. */}
          {isTeacher && editing && (
            <AssignmentComposer
              token={token}
              classId={classId}
              topics={topics}
              editing={assignment}
              onDone={(updated) => {
                setEditing(false);
                if (updated) onChanged(updated);
              }}
            />
          )}
        </div>
        {isTeacher &&
          (confirming ? (
            <span className="row" style={{ gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
              <span className="hint" style={{ margin: 0 }} role="alert">
                {deleteAssignmentWarning(assignment.submitted_count, tf)}
              </span>
              <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </button>
              <button className="text-btn danger" onClick={remove} disabled={busy}>
                {busy ? "…" : "Delete"}
              </button>
            </span>
          ) : (
            <span className="row" style={{ gap: 4, alignItems: "flex-start" }}>
              <button
                className="text-btn"
                onClick={() => setEditing((v) => !v)}
                aria-expanded={editing}
                aria-label="Edit this assignment"
              >
                Edit
              </button>
              <button
                className="text-btn danger"
                onClick={() => setConfirming(true)}
                disabled={busy}
                aria-label="Delete"
              >
                Delete
              </button>
            </span>
          ))}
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
  onRegraded,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  take: AssignmentSubmission;
  showPiece: boolean;
  /** Re-reads the roster after the teacher moves a mark. */
  onRegraded?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // The regrade form, open only when the teacher asks for it.
  const [regrading, setRegrading] = useState(false);
  const [mark, setMark] = useState("");
  const [why, setWhy] = useState("");
  const [saving, setSaving] = useState(false);
  const tf = useTf();
  // Held in a ref as well so unmount can revoke it without reading state.
  const urlRef = useRef<string | null>(null);
  const overridden = take.override_score != null;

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

  const saveMark = async (clear: boolean) => {
    if (saving) return;
    const value = clear ? null : Number(mark);
    if (!clear && (!Number.isFinite(value) || value! < 0 || value! > 100)) {
      setError("Give a mark between 0 and 100.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await community.overrideSubmissionGrade(
        token,
        classId,
        assignmentId,
        take.id,
        value,
        why.trim() || undefined,
      );
      setRegrading(false);
      onRegraded?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ padding: "2px 0 2px 36px" }}>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span className="mono">{Math.round(take.score)}</span>
        {/* An overridden mark shows the engine's beside it rather than replacing
            it — a grade that silently changed is the thing teachers and students
            both distrust about automatic marking. */}
        {overridden && take.engine_score != null && (
          <span className="hint" style={{ margin: 0 }}>
            (engine {Math.round(take.engine_score)})
          </span>
        )}
        <span className="hint" style={{ margin: 0 }}>
          {[
            showPiece && take.piece_title,
            take.notes_total ? tf("{hit}/{total} notes", { hit: take.notes_hit ?? 0, total: take.notes_total }) : null,
            timeAgo(take.submitted_at),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {take.late && <span className="chip chip-missing">Late</span>}
        {!take.has_audio ? (
          <span className="hint" style={{ margin: 0 }}>
            recording no longer stored
          </span>
        ) : url ? null : (
          <button className="text-btn" onClick={() => void load()} disabled={loading}>
            {loading ? "Loading…" : "▶ Listen"}
          </button>
        )}
        {onRegraded && (
          <button
            className="text-btn"
            onClick={() => {
              setMark(take.override_score != null ? String(take.override_score) : "");
              setWhy(take.override_note ?? "");
              setRegrading((v) => !v);
            }}
            aria-expanded={regrading}
          >
            {overridden ? "Change mark" : "Mark by hand"}
          </button>
        )}
      </div>
      {take.override_note && !regrading && (
        <p className="hint" style={{ margin: "2px 0 0" }}>
          “{take.override_note}”
        </p>
      )}
      {regrading && (
        <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap" }}>
          <input
            type="number"
            min={0}
            max={100}
            value={mark}
            placeholder="0–100"
            onChange={(e) => setMark(e.target.value)}
            style={{ width: 90 }}
            aria-label="Your mark for this take"
          />
          <input
            type="text"
            value={why}
            placeholder="Why (the student sees this)"
            onChange={(e) => setWhy(e.target.value)}
            style={{ flex: 1, minWidth: 140 }}
            aria-label="Why you moved the mark"
          />
          <button className="primary" onClick={() => void saveMark(false)} disabled={saving}>
            Save
          </button>
          {overridden && (
            <button className="text-btn" onClick={() => void saveMark(true)} disabled={saving}>
              Use engine grade
            </button>
          )}
        </div>
      )}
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
  const tf = useTf();
  // Durable, like the rest of the class: a teacher checking who has turned work in
  // shouldn't lose the answer the moment the building's wifi drops.
  const roster = useCachedResource<AssignmentProgress>(
    assignmentProgressKey(classId, assignmentId),
    () => community.assignmentProgress(token, classId, assignmentId),
    { persist: true },
  );
  const progress = roster.data;
  // Whose feedback thread is open, if any — one at a time keeps the roster short.
  const [openThread, setOpenThread] = useState<string | null>(null);
  // Re-read the roster after a mark moves, so the totals agree with it.
  const refreshRoster = roster.refresh;

  if (!progress) {
    return (
      <p className="hint" style={{ margin: "6px 0 0" }}>
        {roster.error ? "Not saved on this device yet — reconnect to see it." : "Loading…"}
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
  const awaiting = progress.counts.awaiting_reply ?? 0;
  return (
    <div style={{ marginTop: 6 }}>
      {/* The teacher's actual to-do list on this assignment. */}
      {awaiting > 0 && (
        <p className="hint" style={{ margin: "0 0 4px" }}>
          {awaiting} turned in and waiting on your feedback.
        </p>
      )}
      {progress.students.map((s) => {
        const takes = s.submissions ?? [];
        const threadOpen = openThread === s.user.username;
        return (
          <div key={s.user.username}>
            <div className="row" style={{ gap: 8, alignItems: "center", padding: "4px 0" }}>
              <ClassAvatar name={s.user.display_name} size={28} url={s.user.avatar} />
              <span className="post-names" style={{ flex: 1, minWidth: 0 }}>
                <span className="post-display" translate="no">
                  {s.user.display_name}
                </span>
                <span className="post-handle mono">
                  {takes.length > 1
                    ? tf("Turned in {n} takes · best {best}", {
                        n: takes.length,
                        best: Math.round(s.submitted_best ?? 0),
                      })
                    : takes.length === 1
                      ? tf("Turned in 1 take · best {best}", {
                          best: Math.round(s.submitted_best ?? 0),
                        })
                    : s.verified
                      ? tf("Practising — played {n}×, best {best}", {
                          n: s.attempts,
                          best: Math.round(s.best_score ?? 0),
                        })
                      : s.practice_seconds
                        ? // A PDF part: nothing graded it, so time played IS the
                          // progress. Without this the row reads "Not started"
                          // for a student who has been working at it all week.
                          tf("Practising — {time}", {
                            time: formatMinutes(Math.round(s.practice_seconds / 60)),
                          })
                        : s.done
                          ? "Marked done"
                          : "Not started"}
                </span>
              </span>
              {s.late && <span className="chip chip-missing">Late</span>}
              {takes.length > 0 ? (
                <span
                  className="chip"
                  style={{
                    background: "var(--accent-community)",
                    color: "var(--on-accent-community)",
                    borderColor: "transparent",
                  }}
                >
                  {total > 1
                    ? tf("✓ {n}/{total} pieces", { n: s.pieces_played ?? 0, total })
                    : "✓ Turned in"}
                </span>
              ) : s.verified ? (
                <span className="chip">Practising</span>
              ) : (
                s.done && <span className="chip">Done</span>
              )}
              <button
                className="text-btn"
                onClick={() => setOpenThread(threadOpen ? null : s.user.username)}
                aria-expanded={threadOpen}
              >
                {/* Unanswered work is called out, so the roster says who's owed a
                    reply rather than making the teacher remember. */}
                {s.comment_count
                  ? tf("Feedback ({n})", { n: s.comment_count })
                  : takes.length > 0
                    ? "Reply"
                    : "Feedback"}
                {takes.length > 0 && !s.replied ? " •" : ""}
              </button>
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
                onRegraded={() => void refreshRoster()}
              />
            ))}
            {threadOpen && (
              <div style={{ padding: "2px 0 8px 36px" }}>
                <FeedbackThread
                  token={token}
                  classId={classId}
                  assignmentId={assignmentId}
                  student={s.user.username}
                  isTeacher
                  placeholder={tf("Tell {name} what to work on…", { name: s.user.display_name })}
                  onCountChanged={() => void refreshRoster()}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
