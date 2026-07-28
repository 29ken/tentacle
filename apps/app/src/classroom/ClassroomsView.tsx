/**
 * Classrooms: a teacher creates a class and shares its join code; students join
 * with the code and see the assignments the teacher posts.
 *
 * An assignment that sets a piece is turned in by PLAYING it and submitting the
 * take — the recording and the grade it earned go to the teacher together. Only
 * an assignment with nothing to grade ("practise scales 20 minutes") still has a
 * checkbox; the server refuses the tick on the rest.
 *
 * Lives inside the Community tab. `ClassroomsTab` is the list + create/join
 * surface; `ClassroomScreen` is the full-screen view of one class (its own back
 * control), mirroring how StudioRoomView opens over the Community tab.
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
  type ClassRole,
  type ClassroomDetail,
  type ClassroomSummary,
  type CommunityUser,
  type PendingRequest,
} from "../api/community.ts";
import { armHomework } from "./homeworkReporter.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { timeAgo } from "../community/timeago.ts";
import { PiecePicker } from "./PiecePicker.tsx";

/** A musical-note glyph — marks an attached piece, echoing the chip in the feed. */
function NoteIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
    </svg>
  );
}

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

const CLASSES_KEY = "community:classrooms";

/** How many pieces one assignment may set — mirrors the server's MAX_ASSIGN_PIECES,
 *  so the composer stops adding before a post can be refused. */
const MAX_ASSIGNMENT_PIECES = 12;

/** Initial-letter tonal circle (the class views don't need avatar images). */
function ClassAvatar({ name, size = 36, url }: { name: string; size?: number; url?: string }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.44 }}>
      {url ? <img src={url} alt="" className="avatar-img" /> : letter}
    </span>
  );
}

/** One roster row: avatar left, names in the middle, role chip hard right.
 *  The chip is always rendered — `.row` is space-between, so dropping it for
 *  students left only two children and shoved their names to the far right.
 *  `flex:1` makes the names claim the whole middle rather than being centred in
 *  it, so every row's first letter starts at the same x down the list. */
function UserRow({ user, role }: { user: CommunityUser; role: ClassRole }) {
  return (
    <div className="row" style={{ gap: 10, alignItems: "center" }}>
      <ClassAvatar name={user.display_name} size={32} url={user.avatar} />
      <span className="post-names" style={{ flex: 1, textAlign: "left" }}>
        <span className="post-display">{user.display_name}</span>
        <span className="post-handle mono">@{user.username}</span>
      </span>
      <span className="chip">{role === "teacher" ? "Teacher" : "Student"}</span>
    </div>
  );
}

// --- The Community "Classes" tab: your classes + create / join ----------------

export function ClassroomsTab({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: number) => void;
}) {
  const classes = useCachedResource<ClassroomSummary[]>(
    CLASSES_KEY,
    () => community.myClassrooms(token).then((r) => r.classrooms),
    { ttl: 20_000 },
  );
  const list = classes.data ?? [];

  return (
    <PullToRefresh onRefresh={classes.refresh}>
      <JoinOrCreate token={token} onChanged={classes.refresh} onOpen={onOpen} />

      <div className="panel">
        <div className="row">
          <strong>Your classes</strong>
        </div>
        {classes.error && (
          <p className="hint" style={{ margin: 0 }}>
            Classes aren't available yet — check the server address in Settings.
          </p>
        )}
        {!classes.error && list.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            You're not in any class yet. Create one to teach, or join with a code from your teacher.
          </p>
        )}
        {list.map((c) =>
          c.status === "pending" ? (
            <PendingClassRow key={c.id} token={token} cls={c} onChanged={classes.refresh} />
          ) : (
            <button key={c.id} className="live-studio-row" onClick={() => onOpen(c.id)}>
              <ClassAvatar name={c.name} size={40} />
              <span className="post-names">
                <span className="post-display">{c.name}</span>
                <span className="post-handle mono">
                  {c.role === "teacher" ? "You teach" : `${c.owner.display_name}`} ·{" "}
                  {c.member_count} {c.member_count === 1 ? "member" : "members"} ·{" "}
                  {c.assignment_count} {c.assignment_count === 1 ? "assignment" : "assignments"}
                </span>
              </span>
              {c.role === "teacher" && (c.pending_count ?? 0) > 0 && (
                <span
                  className="chip"
                  style={{ background: "var(--accent-community)", color: "#fff", borderColor: "transparent" }}
                >
                  {c.pending_count} {c.pending_count === 1 ? "request" : "requests"}
                </span>
              )}
              {c.role === "teacher" && <span className="chip">Teacher</span>}
            </button>
          ),
        )}
      </div>
    </PullToRefresh>
  );
}

/** A class you've asked to join but the teacher hasn't approved yet: it isn't
 *  openable, so it shows a waiting state with a way to withdraw the request. */
function PendingClassRow({
  token,
  cls,
  onChanged,
}: {
  token: string;
  cls: ClassroomSummary;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    try {
      await community.leaveClassroom(token, cls.id);
      onChanged();
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="live-studio-row" style={{ opacity: 0.85 }}>
      <ClassAvatar name={cls.name} size={40} />
      <span className="post-names">
        <span className="post-display">{cls.name}</span>
        <span className="post-handle mono">
          Waiting for {cls.owner.display_name} to approve you
        </span>
      </span>
      <span className="chip">Pending</span>
      <button className="text-btn danger" onClick={cancel} disabled={busy}>
        {busy ? "…" : "Cancel"}
      </button>
    </div>
  );
}

/** The ways into a class. Teachers can type a code to join OR name a new class to
 *  create; students can only join by code (and then wait for the teacher's OK).
 *  A fresh join is a REQUEST, so it doesn't open the class — it shows a "waiting
 *  for approval" note and the class then lives in the list as a pending card. */
function JoinOrCreate({
  token,
  onChanged,
  onOpen,
}: {
  token: string;
  onChanged: () => void;
  onOpen: (id: number) => void;
}) {
  // A student account can't create classes — only teachers. (An account cached by
  // an older client has no role; the server enforces the gate regardless, so we
  // let it see Create rather than hide a control it may be entitled to.)
  const role = useCommunityAuth((s) => s.user?.role);
  const canCreate = role !== "student";

  const [mode, setMode] = useState<"join" | "create">("join");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set after a join request is filed, so we can confirm "waiting for approval"
  // instead of opening a class the student isn't in yet.
  const [requested, setRequested] = useState<string | null>(null);

  const effectiveMode = canCreate ? mode : "join";

  const submit = async () => {
    setBusy(true);
    setError(null);
    setRequested(null);
    try {
      if (effectiveMode === "join") {
        const cls = await community.joinClassroom(token, code.trim());
        setCode("");
        onChanged();
        // Already approved (a re-join) → jump in. Otherwise it's pending: confirm
        // it and leave them on the list, where the pending card now shows.
        if (cls.status === "active") onOpen(cls.id);
        else setRequested(cls.owner.display_name);
      } else {
        const cls = await community.createClassroom(token, name.trim());
        setName("");
        onChanged();
        onOpen(cls.id);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = effectiveMode === "join" ? code.trim().length > 0 : name.trim().length > 0;

  return (
    <div className="panel">
      {canCreate ? (
        <div className="segmented" role="tablist">
          {(
            [
              ["join", "Join a class"],
              ["create", "Create a class"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              className={["segment", mode === id ? "segment-active" : ""].join(" ")}
              onClick={() => {
                setMode(id);
                setError(null);
                setRequested(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : (
        <div className="row">
          <strong>Join a class</strong>
        </div>
      )}

      {effectiveMode === "join" ? (
        <>
          <input
            type="text"
            value={code}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              setRequested(null);
            }}
            placeholder="Class code (e.g. 7KQ4MP)"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={12}
            className="mono"
            style={{ marginTop: 10, letterSpacing: "0.12em" }}
          />
          {requested ? (
            <p className="hint" style={{ marginTop: 6 }}>
              ✓ Request sent — you'll join once {requested} approves you.
            </p>
          ) : (
            <p className="hint" style={{ marginTop: 6 }}>
              Ask your teacher for the class code, then enter it here to ask to join.
            </p>
          )}
        </>
      ) : (
        <>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Class name (e.g. Tuesday Violin Studio)"
            maxLength={60}
            style={{ marginTop: 10 }}
          />
          <p className="hint" style={{ marginTop: 6 }}>
            You'll get a code to share so your students can ask to join.
          </p>
        </>
      )}

      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="primary" disabled={busy || !canSubmit} onClick={submit}>
          {busy ? "…" : effectiveMode === "join" ? "Ask to join" : "Create"}
        </button>
      </div>
    </div>
  );
}

// --- Full-screen view of one class -------------------------------------------

export function ClassroomScreen({
  token,
  classId,
  onBack,
  onOpenUser,
  onPlayScore,
}: {
  token: string;
  classId: number;
  onBack: () => void;
  onOpenUser: (username: string) => void;
  /** Open an attached piece's sheet music in the play view. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
}) {
  const [cls, setCls] = useState<ClassroomDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    community
      .getClassroom(token, classId)
      .then((c) => !cancelled && setCls(c))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, classId]);

  if (error) {
    return (
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>Class</strong>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {error}
        </p>
      </div>
    );
  }

  if (!cls) {
    return (
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>Class</strong>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Loading…
        </p>
      </div>
    );
  }

  const isTeacher = cls.role === "teacher";

  return (
    <>
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>{cls.name}</strong>
        </div>
        {/* The code is the teacher's to hand out — students never see it. */}
        {isTeacher && cls.code && (
          <CodeShare
            code={cls.code}
            token={token}
            classId={cls.id}
            onRefreshed={(updated) => setCls(updated)}
          />
        )}
        <p className="hint" style={{ margin: 0 }}>
          {isTeacher ? "You teach this class" : `Taught by ${cls.owner.display_name}`} ·{" "}
          {cls.member_count} {cls.member_count === 1 ? "member" : "members"}
        </p>
      </div>

      {isTeacher && (cls.pending?.length ?? 0) > 0 && (
        <JoinRequests
          token={token}
          classId={cls.id}
          pending={cls.pending}
          onChanged={(updated) => setCls(updated)}
        />
      )}

      {isTeacher && (
        <AssignmentComposer
          token={token}
          classId={cls.id}
          onPosted={(updated) => setCls(updated)}
        />
      )}

      <div className="panel">
        <div className="row">
          <strong>Assignments</strong>
        </div>
        {cls.assignments.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {isTeacher
              ? "No assignments yet — post the first one above."
              : "No assignments yet. Check back soon!"}
          </p>
        )}
        {cls.assignments.map((a) => (
          <AssignmentCard
            key={a.id}
            assignment={a}
            classId={cls.id}
            token={token}
            isTeacher={isTeacher}
            onPlayScore={onPlayScore}
            onChanged={(updated) => setCls(updated)}
            onDoneToggled={(done) =>
              setCls((prev) =>
                prev
                  ? {
                      ...prev,
                      assignments: prev.assignments.map((x) =>
                        x.id === a.id
                          ? { ...x, done, done_count: x.done_count + (done ? 1 : -1) }
                          : x,
                      ),
                    }
                  : prev,
              )
            }
          />
        ))}
      </div>

      <div className="panel">
        <div className="row">
          <strong>Members</strong>
        </div>
        {cls.members.map((m) => (
          <button
            key={m.user.username}
            className="text-btn"
            style={{ display: "block", textAlign: "left", width: "100%", padding: "6px 0" }}
            onClick={() => onOpenUser(m.user.username)}
          >
            <UserRow user={m.user} role={m.role} />
          </button>
        ))}
      </div>

      <div className="panel">
        <LeaveOrDelete
          token={token}
          classId={cls.id}
          isTeacher={isTeacher}
          onDone={onBack}
        />
      </div>
    </>
  );
}

/** Shows the join code with a tap-to-copy button, plus the teacher's manual
 *  refresh: minting a new code retires the old one, for when a code has been
 *  passed around past the students it was meant for. The refresh sits BESIDE the
 *  copy button rather than inside it — a button can't nest in a button — and asks
 *  once before it swaps the code out. */
function CodeShare({
  code,
  token,
  classId,
  onRefreshed,
}: {
  code: string;
  token: string;
  classId: number;
  onRefreshed: (updated: ClassroomDetail) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — the code is on screen to read anyway */
    }
  };

  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      onRefreshed(await community.refreshClassCode(token, classId));
      setConfirming(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ margin: "10px 0" }}>
      <button className="class-code" onClick={copy} aria-label="Copy the class join code">
        <span className="hint" style={{ margin: 0 }}>
          Class code
        </span>
        <span className="mono class-code-value">{code}</span>
        <span className="chip">{copied ? "Copied!" : "Tap to copy"}</span>
      </button>
      <div className="row" style={{ gap: 8, marginTop: 6 }}>
        <span className="hint" style={{ margin: 0, flex: 1 }}>
          {confirming
            ? "New code? The old one stops working."
            : "Share it with your students to let them join."}
        </span>
        {confirming && (
          <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </button>
        )}
        <button
          className="text-btn"
          onClick={confirming ? refresh : () => setConfirming(true)}
          disabled={busy}
        >
          {busy ? "…" : "New code"}
        </button>
      </div>
      {error && <p className="status-bad">{error}</p>}
    </div>
  );
}

/** Teacher-only: students who entered the code and are waiting to be let in. The
 *  teacher accepts (they join the roster) or denies (their request is dropped). */
function JoinRequests({
  token,
  classId,
  pending,
  onChanged,
}: {
  token: string;
  classId: number;
  pending: PendingRequest[];
  onChanged: (updated: ClassroomDetail) => void;
}) {
  // The username currently being approved/denied (disables just its two buttons).
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (username: string, approve: boolean) => {
    if (busy) return;
    setBusy(username);
    try {
      const updated = approve
        ? await community.approveMember(token, classId, username)
        : await community.denyMember(token, classId, username);
      onChanged(updated);
    } catch {
      setBusy(null); // leave the request in place so the teacher can retry
    }
  };

  return (
    <div className="panel">
      <div className="row" style={{ gap: 8 }}>
        <strong>Join requests</strong>
        <span
          className="chip"
          style={{ background: "var(--accent-community)", color: "#fff", borderColor: "transparent" }}
        >
          {pending.length}
        </span>
      </div>
      {pending.map((p) => {
        const working = busy === p.user.username;
        return (
          <div
            key={p.user.username}
            className="row"
            style={{ gap: 8, alignItems: "center", padding: "6px 0" }}
          >
            <ClassAvatar name={p.user.display_name} size={32} url={p.user.avatar} />
            <span className="post-names" style={{ flex: 1, minWidth: 0 }}>
              <span className="post-display">{p.user.display_name}</span>
              <span className="post-handle mono">@{p.user.username}</span>
            </span>
            <button
              className="text-btn danger"
              onClick={() => act(p.user.username, false)}
              disabled={working}
            >
              Deny
            </button>
            <button
              className="primary"
              onClick={() => act(p.user.username, true)}
              disabled={working}
            >
              {working ? "…" : "Accept"}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Teacher's "post an assignment" form — a titled card with labelled fields and
 *  the Library pieces you attach (not type), echoing Google Classroom's composer.
 *  One assignment can set several pieces: a scale, an etude, the repertoire. */
function AssignmentComposer({
  token,
  classId,
  onPosted,
}: {
  token: string;
  classId: number;
  onPosted: (updated: ClassroomDetail) => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pieces, setPieces] = useState<LibraryScore[]>([]);
  const [picking, setPicking] = useState(false);
  const [due, setDue] = useState("");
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
      });
      setTitle("");
      setBody("");
      setPieces([]);
      setDue("");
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

/** Students leave; teachers delete (with a confirm). */
function LeaveOrDelete({
  token,
  classId,
  isTeacher,
  onDone,
}: {
  token: string;
  classId: number;
  isTeacher: boolean;
  onDone: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const act = async () => {
    setBusy(true);
    try {
      if (isTeacher) await community.deleteClassroom(token, classId);
      else await community.leaveClassroom(token, classId);
      onDone();
    } catch {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (!confirming) {
    return (
      <button className="text-btn danger" onClick={() => setConfirming(true)}>
        {isTeacher ? "Delete this class" : "Leave this class"}
      </button>
    );
  }
  return (
    <div className="row" style={{ gap: 8 }}>
      <span className="hint" style={{ margin: 0, flex: 1 }}>
        {isTeacher ? "Delete for everyone? This can't be undone." : "Leave this class?"}
      </span>
      <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
        Cancel
      </button>
      <button className="text-btn danger" onClick={act} disabled={busy}>
        {busy ? "…" : isTeacher ? "Delete" : "Leave"}
      </button>
    </div>
  );
}
