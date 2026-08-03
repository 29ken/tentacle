/**
 * The People tab — the class roster, sectioned like Google Classroom: Teachers
 * on top, then Students (with the teacher's join-request inbox above them, and
 * a per-student Remove for the teacher). Leaving/deleting the class lives at
 * the bottom — it's about your own membership, so it belongs with the people.
 */
import { useState, type ReactNode } from "react";
import {
  community,
  type ClassroomDetail,
  type CommunityUser,
  type PendingRequest,
} from "../api/community.ts";
import { ClassAvatar } from "./shared.tsx";

export function PeopleTab({
  token,
  cls,
  isTeacher,
  onChanged,
  onOpenUser,
  onLeft,
}: {
  token: string;
  cls: ClassroomDetail;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  onOpenUser: (username: string) => void;
  /** Called after leaving/deleting the class (there's nothing left to show). */
  onLeft: () => void;
}) {
  const teachers = cls.members.filter((m) => m.role === "teacher");
  const students = cls.members.filter((m) => m.role !== "teacher");

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>Teachers</strong>
        </div>
        {teachers.map((m) => (
          <PersonRow key={m.user.username} user={m.user} onOpenUser={onOpenUser}>
            {m.user.username === cls.owner.username ? (
              <span className="chip">Owner</span>
            ) : (
              cls.is_owner && (
                <RoleButton
                  token={token}
                  classId={cls.id}
                  username={m.user.username}
                  to="student"
                  label="Make student"
                  onChanged={onChanged}
                />
              )
            )}
          </PersonRow>
        ))}
      </div>

      {isTeacher && cls.pending.length > 0 && (
        <JoinRequests token={token} classId={cls.id} pending={cls.pending} onChanged={onChanged} />
      )}

      <div className="panel">
        <div className="row">
          <strong>Students</strong>
          <span className="hint" style={{ margin: 0 }}>
            {students.length} {students.length === 1 ? "student" : "students"}
          </span>
        </div>
        {students.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {isTeacher
              ? "No students yet — share the class code from the Stream."
              : "No classmates yet."}
          </p>
        )}
        {students.map((m) => (
          <PersonRow key={m.user.username} user={m.user} onOpenUser={onOpenUser}>
            {cls.is_owner && (
              <RoleButton
                token={token}
                classId={cls.id}
                username={m.user.username}
                to="teacher"
                label="Make co-teacher"
                onChanged={onChanged}
              />
            )}
            {isTeacher && (
              <RemoveStudent
                token={token}
                classId={cls.id}
                username={m.user.username}
                onChanged={onChanged}
              />
            )}
          </PersonRow>
        ))}
      </div>

      <div className="panel">
        <LeaveOrDelete token={token} classId={cls.id} isTeacher={isTeacher} onDone={onLeft} />
      </div>
    </>
  );
}

/** One roster row: tap the person to open their profile; anything passed as
 *  children (the teacher's Remove) sits hard right, outside the tap target. */
function PersonRow({
  user,
  onOpenUser,
  children,
}: {
  user: CommunityUser;
  onOpenUser: (username: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="row" style={{ gap: 8, alignItems: "center" }}>
      <button
        className="text-btn person-row-open"
        onClick={() => onOpenUser(user.username)}
        style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, padding: "6px 0", textAlign: "left" }}
      >
        <ClassAvatar name={user.display_name} size={32} url={user.avatar} />
        <span className="post-names" style={{ flex: 1, textAlign: "left" }}>
          <span className="post-display">{user.display_name}</span>
          <span className="post-handle mono">@{user.username}</span>
        </span>
      </button>
      {children}
    </div>
  );
}

/** Owner-only: make a member a co-teacher of this class, or put them back.
 *
 *  Only the OWNER sees this, not every teacher — otherwise the first co-teacher
 *  could demote the person whose class it is. It's scoped to this class and has
 *  nothing to do with the account-level role that gates creating one. */
function RoleButton({
  token,
  classId,
  username,
  to,
  label,
  onChanged,
}: {
  token: string;
  classId: number;
  username: string;
  to: "teacher" | "student";
  label: string;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        className="text-btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            onChanged(await community.setMemberRole(token, classId, username, to));
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </button>
      {error && <span className="status-bad">{error}</span>}
    </>
  );
}

/** Teacher-only: drop a student from the roster (they can re-request with the
 *  code). Two taps — the second confirms. */
function RemoveStudent({
  token,
  classId,
  username,
  onChanged,
}: {
  token: string;
  classId: number;
  username: string;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      onChanged(await community.denyMember(token, classId, username));
    } catch {
      setBusy(false);
      setConfirming(false);
    }
  };
  if (!confirming) {
    return (
      <button className="text-btn danger" onClick={() => setConfirming(true)}>
        Remove
      </button>
    );
  }
  return (
    <span className="row" style={{ gap: 6 }}>
      <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
        Cancel
      </button>
      <button className="text-btn danger" onClick={remove} disabled={busy}>
        {busy ? "…" : "Confirm"}
      </button>
    </span>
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
