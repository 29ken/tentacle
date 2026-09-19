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
  type ClassStudent,
  type ClassStudents,
  type CommunityUser,
  type PendingRequest,
} from "../api/community.ts";
import { useTf } from "../i18n.ts";
import { dropCacheDeep, useCachedResource } from "../state/resourceCache.ts";
import { dayKey } from "../state/studioTime.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { eligibleNewOwners } from "./ownership.ts";
import { ClassAvatar, classKey, classStudentsKey } from "./shared.tsx";
import { StudentDetail } from "./StudentDetail.tsx";
import {
  attention,
  formatMinutes,
  lastPractisedLabel,
  needsAttention,
  rosterSummary,
} from "./studentStats.ts";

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

  // Practice, teacher-only. Fetched here rather than with the class so a student
  // never even issues the request (the server 403s them regardless). A failure
  // is swallowed: the roster is the important part and must still render — and
  // it's durable, so offline the teacher still sees who has been practising as of
  // the last time this loaded.
  const stats = useCachedResource<ClassStudents>(
    classStudentsKey(cls.id),
    () => community.classStudents(token, cls.id, dayKey()),
    { persist: true, enabled: isTeacher },
  );
  const practice: Record<string, ClassStudent> = stats.data
    ? Object.fromEntries(stats.data.students.map((s) => [s.user.username, s]))
    : {};
  const meta = stats.data
    ? { today: stats.data.today, assignments: stats.data.assignment_count }
    : null;

  const [openStudent, setOpenStudent] = useState<string | null>(null);
  // "Show just them": narrow the roster to the students the summary counts. At
  // orchestra size (60 rows) the count alone still leaves the teacher hunting.
  const [onlyStalled, setOnlyStalled] = useState(false);
  const tf = useTf();

  const withPractice = students
    .map((m) => practice[m.user.username])
    .filter((s): s is ClassStudent => s != null);
  const summary = rosterSummary(withPractice);
  const stalled = withPractice.filter(needsAttention).length;
  // The filter narrows, never reorders — and quietly stands down once everyone
  // has practised (or the practice fetch failed and there's nothing to narrow by).
  const filtering = onlyStalled && stalled > 0;
  const visibleStudents = filtering
    ? students.filter((m) => {
        const p = practice[m.user.username];
        return p != null && needsAttention(p);
      })
    : students;
  const shown = openStudent ? practice[openStudent] : null;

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
        {/* The Monday answer, once, at the top — a verdict rather than a number,
            and no reordering of the list underneath it. */}
        {summary && (
          <p
            className="hint"
            style={{
              margin: "2px 0 6px",
              fontWeight: 600,
              color: summary.startsWith("Everyone")
                ? "var(--status-ok)"
                : "var(--status-bad)",
            }}
          >
            {summary}
            {stalled > 0 && (
              <>
                {" · "}
                <button
                  className="text-btn"
                  aria-pressed={filtering}
                  onClick={() => setOnlyStalled((v) => !v)}
                >
                  {filtering ? tf("Show all {n}", { n: students.length }) : "Show just them"}
                </button>
              </>
            )}
          </p>
        )}
        {students.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {isTeacher
              ? "No students yet — share the class code from the Stream."
              : "No classmates yet."}
          </p>
        )}
        {visibleStudents.map((m) => (
          <PersonRow
            key={m.user.username}
            user={m.user}
            // For a teacher the name opens this student's practice, which is what
            // they came for; for a classmate it still opens the public profile.
            onOpenUser={
              isTeacher && practice[m.user.username]
                ? () => setOpenStudent(m.user.username)
                : onOpenUser
            }
            practice={isTeacher ? practice[m.user.username] : undefined}
          >
            {/* "Make co-teacher" used to sit here, on every row. Promoting a
                member is rare (and only a consented teacher account can be, so
                on most rows the server would refuse it), and a button per row on
                a 40-strong orchestra squeezed the practice line down to
                "2 weeks …". It lives in the member's own panel now. */}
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
        {isTeacher && <BoardSwitch token={token} cls={cls} onChanged={onChanged} />}
        {cls.is_owner && <TransferOwnership token={token} cls={cls} onChanged={onChanged} />}
        <LeaveOrDelete token={token} classId={cls.id} isOwner={cls.is_owner} onDone={onLeft} />
      </div>

      {shown && meta && (
        <StudentDetail
          student={shown}
          today={meta.today}
          assignmentCount={meta.assignments}
          onClose={() => setOpenStudent(null)}
        >
          {cls.is_owner && (
            <RoleButton
              token={token}
              classId={cls.id}
              username={shown.user.username}
              to="teacher"
              label="Make co-teacher"
              onChanged={(updated) => {
                onChanged(updated);
                setOpenStudent(null);
              }}
            />
          )}
        </StudentDetail>
      )}
    </>
  );
}

/** One roster row: tap the person to open their profile; anything passed as
 *  children (the teacher's Remove) sits hard right, outside the tap target. */
function PersonRow({
  user,
  onOpenUser,
  practice,
  children,
}: {
  user: CommunityUser;
  onOpenUser: (username: string) => void;
  /** A teacher's view of this student's practice; absent for everyone else, and
   *  the row then reads exactly as it always did. */
  practice?: ClassStudent;
  children?: ReactNode;
}) {
  // The handle is only useful to a classmate looking someone up. A teacher wants
  // to know whether they're playing, so that line takes the slot instead.
  const state = practice ? attention(practice) : null;
  const tf = useTf();
  return (
    <div className="row" style={{ gap: 8, alignItems: "center" }}>
      <button
        className="text-btn person-row-open"
        onClick={() => onOpenUser(user.username)}
        style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, padding: "6px 0", textAlign: "left" }}
      >
        <ClassAvatar name={user.display_name} size={32} url={user.avatar} />
        <span className="post-names" style={{ flex: 1, textAlign: "left" }}>
          <span className="post-display" translate="no">
            {user.display_name}
          </span>
          {practice ? (
            <span
              className="post-handle"
              style={{
                color: state === "ok" ? undefined : "var(--status-bad)",
              }}
            >
              {lastPractisedLabel(practice.days_since)}
              {practice.minutes_7d > 0 && (
                <>
                  {" · "}
                  {tf("{time} this week", { time: formatMinutes(practice.minutes_7d) })}
                </>
              )}
            </span>
          ) : (
            <span className="post-handle mono" translate="no">
              @{user.username}
            </span>
          )}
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
  // Approving is a decision only the server can record. Offline, the failure path
  // here is silent (the request just stays put), so the buttons say why instead.
  const online = useConnectivity((s) => s.online);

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
          style={{ background: "var(--accent-community)", color: "var(--on-accent-community)", borderColor: "transparent" }}
        >
          {pending.length}
        </span>
      </div>
      {!online && (
        <p className="hint" style={{ margin: "4px 0 0" }}>
          You're offline — these will wait until you reconnect.
        </p>
      )}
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
              <span className="post-display" translate="no">
                {p.user.display_name}
              </span>
              <span className="post-handle mono" translate="no">
                @{p.user.username}
              </span>
            </span>
            <button
              className="text-btn danger"
              onClick={() => act(p.user.username, false)}
              disabled={working || !online}
            >
              Deny
            </button>
            <button
              className="primary"
              onClick={() => act(p.user.username, true)}
              disabled={working || !online}
            >
              {working ? "…" : "Accept"}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The teacher's switch for the class practice board — whether classmates see
 * each other's minutes this week (Community → Friends → Class). On by default:
 * a class practising in the open is the point of it, but a teacher who would
 * rather not rank children can turn it off in one tap. Only they see the roster's
 * practice either way.
 */
function BoardSwitch({
  token,
  cls,
  onChanged,
}: {
  token: string;
  cls: ClassroomDetail;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const on = cls.show_leaderboard !== false; // absent (older server) = on
  const [busy, setBusy] = useState(false);
  const online = useConnectivity((s) => s.online);
  const flip = async () => {
    setBusy(true);
    try {
      onChanged(await community.editClassroom(token, cls.id, { show_leaderboard: !on }));
    } catch {
      /* the switch just stays where it was */
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row" style={{ gap: 8, marginBottom: 10 }}>
      <span style={{ flex: 1 }}>
        Class practice board
        <span className="hint" style={{ display: "block", margin: 0 }}>
          {on
            ? "Students see each other's practice time this week."
            : "Off — only you see who is practising."}
        </span>
      </span>
      <button
        className={on ? "tonal" : "primary"}
        onClick={flip}
        disabled={busy || !online}
        aria-pressed={on}
      >
        {busy ? "…" : on ? "On" : "Off"}
      </button>
    </div>
  );
}

/** Owner-only: hand the class to a co-teacher. This is what lets a teacher go —
 *  the owner cannot leave the class or delete their account while they own it,
 *  and the account-deletion refusal names this control. Two taps: pick, then
 *  confirm. The picker is narrowed to the co-teachers the roster shows; whether
 *  one of them is a consented teacher ACCOUNT only the server knows, and its
 *  refusal is shown as-is. */
function TransferOwnership({
  token,
  cls,
  onChanged,
}: {
  token: string;
  cls: ClassroomDetail;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useConnectivity((s) => s.online);
  const tf = useTf();
  const candidates = eligibleNewOwners(cls);
  const chosen = candidates.find((u) => u.username === username) ?? null;

  const act = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await community.transferOwnership(token, cls.id, chosen.username));
      setPicking(false);
      setUsername("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!picking) {
    return (
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button
          className="text-btn"
          onClick={() => setPicking(true)}
          disabled={candidates.length === 0}
        >
          Transfer ownership
        </button>
        {candidates.length === 0 && (
          <span className="hint" style={{ margin: 0 }}>
            Make a co-teacher first — only a co-teacher can take over the class.
          </span>
        )}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span className="hint" style={{ margin: 0 }}>
        Hand this class to a co-teacher. You stay in it as a teacher.
      </span>
      <select
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        disabled={busy}
        aria-label="New owner"
      >
        <option value="">Choose a co-teacher</option>
        {candidates.map((u) => (
          <option key={u.username} value={u.username}>
            {u.display_name || u.username}
          </option>
        ))}
      </select>
      {chosen && (
        <span className="hint" style={{ margin: 0 }}>
          {!online
            ? "You're offline — this needs a connection."
            : tf("Hand this class to {name}? This can't be undone.", {
                name: chosen.display_name || chosen.username,
              })}
        </span>
      )}
      {error && <span className="status-bad">{error}</span>}
      <div className="row" style={{ gap: 8 }}>
        <button
          className="text-btn"
          onClick={() => {
            setPicking(false);
            setUsername("");
            setError(null);
          }}
          disabled={busy}
        >
          Cancel
        </button>
        <button className="text-btn danger" onClick={act} disabled={busy || !online || !chosen}>
          {busy ? "…" : "Hand over"}
        </button>
      </div>
    </div>
  );
}

/**
 * The owner deletes (with a confirm); everyone else leaves.
 *
 * Keyed on `is_owner`, not on being a teacher: a co-teacher is a promoted member,
 * and deleting cascades the roster, every assignment, every grade and every turned-in
 * recording. Whoever's class it is decides that. A co-teacher can still leave.
 */
function LeaveOrDelete({
  token,
  classId,
  isOwner,
  onDone,
}: {
  token: string;
  classId: number;
  isOwner: boolean;
  onDone: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // Leaving/deleting fails silently offline (the catch just resets the buttons),
  // which would read as "the app ignored me" on a destructive action.
  const online = useConnectivity((s) => s.online);

  const act = async () => {
    setBusy(true);
    try {
      if (isOwner) await community.deleteClassroom(token, classId);
      else await community.leaveClassroom(token, classId);
      // The class is gone for you — so is everything the device kept of it. The
      // roster, the join code, the gradebook and the private feedback threads are
      // all cached durably under the class's key, and "deleted for everyone, this
      // can't be undone" has to be true of this device too.
      dropCacheDeep(classKey(classId));
      onDone();
    } catch {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (!confirming) {
    return (
      <button className="text-btn danger" onClick={() => setConfirming(true)}>
        {isOwner ? "Delete this class" : "Leave this class"}
      </button>
    );
  }
  return (
    <div className="row" style={{ gap: 8 }}>
      <span className="hint" style={{ margin: 0, flex: 1 }}>
        {!online
          ? "You're offline — this needs a connection."
          : isOwner
            ? "Delete for everyone? This can't be undone."
            : "Leave this class?"}
      </span>
      <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
        Cancel
      </button>
      <button className="text-btn danger" onClick={act} disabled={busy || !online}>
        {busy ? "…" : isOwner ? "Delete" : "Leave"}
      </button>
    </div>
  );
}
