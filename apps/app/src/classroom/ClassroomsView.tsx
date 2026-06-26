/**
 * Classrooms: a teacher creates a class and shares its join code; students join
 * with the code and see the assignments the teacher posts (and tick them done).
 *
 * Lives inside the Community tab. `ClassroomsTab` is the list + create/join
 * surface; `ClassroomScreen` is the full-screen view of one class (its own back
 * control), mirroring how StudioRoomView opens over the Community tab.
 */
import { useEffect, useState } from "react";
import {
  community,
  type Assignment,
  type ClassroomDetail,
  type ClassroomSummary,
  type CommunityUser,
} from "../api/community.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { timeAgo } from "../community/timeago.ts";

const CLASSES_KEY = "community:classrooms";

/** Initial-letter tonal circle (the class views don't need avatar images). */
function ClassAvatar({ name, size = 36, url }: { name: string; size?: number; url?: string }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.44 }}>
      {url ? <img src={url} alt="" className="avatar-img" /> : letter}
    </span>
  );
}

function UserRow({ user, role }: { user: CommunityUser; role: string }) {
  return (
    <div className="row" style={{ gap: 10, alignItems: "center" }}>
      <ClassAvatar name={user.display_name} size={32} url={user.avatar} />
      <span className="post-names">
        <span className="post-display">{user.display_name}</span>
        <span className="post-handle mono">@{user.username}</span>
      </span>
      {role === "teacher" && <span className="chip">Teacher</span>}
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
        {list.map((c) => (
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
            {c.role === "teacher" && <span className="chip">Teacher</span>}
          </button>
        ))}
      </div>
    </PullToRefresh>
  );
}

/** The two ways into a class: type a code to join, or name a new one to create. */
function JoinOrCreate({
  token,
  onChanged,
  onOpen,
}: {
  token: string;
  onChanged: () => void;
  onOpen: (id: number) => void;
}) {
  const [mode, setMode] = useState<"join" | "create">("join");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const cls =
        mode === "join"
          ? await community.joinClassroom(token, code.trim())
          : await community.createClassroom(token, name.trim());
      setCode("");
      setName("");
      onChanged();
      onOpen(cls.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = mode === "join" ? code.trim().length > 0 : name.trim().length > 0;

  return (
    <div className="panel">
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
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "join" ? (
        <>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Class code (e.g. 7KQ4MP)"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={12}
            className="mono"
            style={{ marginTop: 10, letterSpacing: "0.12em" }}
          />
          <p className="hint" style={{ marginTop: 6 }}>
            Ask your teacher for the class code, then enter it here to join.
          </p>
        </>
      ) : (
        <>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Class name (e.g. Tuesday Violin Studio)"
            maxLength={60}
            style={{ marginTop: 10 }}
          />
          <p className="hint" style={{ marginTop: 6 }}>
            You'll get a code to share so your students can join.
          </p>
        </>
      )}

      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="primary" disabled={busy || !canSubmit} onClick={submit}>
          {busy ? "…" : mode === "join" ? "Join" : "Create"}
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
}: {
  token: string;
  classId: number;
  onBack: () => void;
  onOpenUser: (username: string) => void;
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
        <CodeShare code={cls.code} />
        <p className="hint" style={{ margin: 0 }}>
          {isTeacher ? "You teach this class" : `Taught by ${cls.owner.display_name}`} ·{" "}
          {cls.member_count} {cls.member_count === 1 ? "member" : "members"}
        </p>
      </div>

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

/** Shows the join code with a tap-to-copy button. */
function CodeShare({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — the code is on screen to read anyway */
    }
  };
  return (
    <button
      className="class-code"
      onClick={copy}
      aria-label="Copy the class join code"
      style={{ margin: "10px 0" }}
    >
      <span className="hint" style={{ margin: 0 }}>
        Class code
      </span>
      <span className="mono class-code-value">{code}</span>
      <span className="chip">{copied ? "Copied!" : "Tap to copy"}</span>
    </button>
  );
}

/** Teacher's "post an assignment" form. */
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
  const [piece, setPiece] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await community.addAssignment(token, classId, {
        title: title.trim(),
        body: body.trim(),
        piece_title: piece.trim() || null,
        due_at: due || null,
      });
      setTitle("");
      setBody("");
      setPiece("");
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
      <div className="row">
        <strong>New assignment</strong>
      </div>
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title (e.g. Practise the Minuet)"
        maxLength={120}
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Instructions (optional)"
        rows={2}
        maxLength={2000}
        style={{ marginTop: 8 }}
      />
      <input
        value={piece}
        onChange={(e) => setPiece(e.target.value)}
        placeholder="Piece to practise (optional)"
        maxLength={120}
        style={{ marginTop: 8 }}
      />
      <label className="hint" style={{ marginTop: 8, display: "block" }}>
        Due date (optional)
        <input
          type="date"
          value={due}
          onChange={(e) => setDue(e.target.value)}
          style={{ marginTop: 4, display: "block" }}
        />
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="primary" disabled={busy || !title.trim()} onClick={post}>
          {busy ? "Posting…" : "Post assignment"}
        </button>
      </div>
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
}: {
  assignment: Assignment;
  classId: number;
  token: string;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  onDoneToggled: (done: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);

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
      <div className="row" style={{ alignItems: "flex-start", gap: 8 }}>
        {!isTeacher && (
          <input
            type="checkbox"
            checked={assignment.done}
            onChange={toggleDone}
            disabled={busy}
            aria-label="Mark done"
            style={{ marginTop: 3 }}
          />
        )}
        <span style={{ flex: 1 }}>
          <span className="post-display">{assignment.title}</span>
          {assignment.body && <p className="assignment-body">{assignment.body}</p>}
          <span className="assignment-meta hint">
            {assignment.piece_title && <span className="chip">🎵 {assignment.piece_title}</span>}
            {assignment.due_at && <span className="chip">Due {assignment.due_at}</span>}
            {isTeacher ? (
              <span>
                {assignment.done_count} turned in
              </span>
            ) : (
              <span>{timeAgo(assignment.created_at)}</span>
            )}
          </span>
        </span>
        {isTeacher && (
          <button className="text-btn danger" onClick={remove} disabled={busy} aria-label="Delete">
            Delete
          </button>
        )}
      </div>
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
