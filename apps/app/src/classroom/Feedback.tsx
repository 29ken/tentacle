/**
 * The private feedback thread on one student's work — the half of the grading
 * loop that used to be missing. A teacher could hear a take and read a score and
 * had no way to say anything back about it.
 *
 * Private means the teacher of the class and that one student, nobody else: this
 * is the channel for "your third finger is flat in bar 12", which is exactly the
 * remark a student shouldn't have to read in front of the class. The teacher
 * passes the student whose thread they're opening; a student passes nobody and
 * gets their own (the server refuses any other reading).
 *
 * The thread is fetched on expand rather than with the class, because a class
 * view already carries every assignment and this would multiply it by the roster.
 * Each thread that HAS been expanded is cached durably, so the remark a student
 * was told to work on is still readable in the practice room with no signal.
 */
import { useRef, useState } from "react";
import { community, type AssignmentComment } from "../api/community.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { timeAgo } from "../community/timeago.ts";
import { UserText } from "../community/UserText.tsx";
import { ClassAvatar, assignmentCommentsKey } from "./shared.tsx";

export function FeedbackThread({
  token,
  classId,
  assignmentId,
  student,
  isTeacher,
  placeholder,
  onCountChanged,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  /** Whose thread — the teacher names a student; a student omits it. */
  student?: string;
  /** Whether the reader teaches this class — a teacher may delete any line in
   *  it, a student only their own. */
  isTeacher: boolean;
  placeholder: string;
  /** Lets the card badge update without re-reading the whole class. */
  onCountChanged?: (count: number) => void;
}) {
  const thread = useCachedResource<AssignmentComment[]>(
    assignmentCommentsKey(classId, assignmentId, student),
    () =>
      community
        .assignmentComments(token, classId, assignmentId, student)
        .then((t) => t.comments),
    { persist: true },
  );
  const comments = thread.data ?? null;
  const setComments = thread.setData;

  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Saying something back is a server act — there's no useful offline draft here
  // (the point of a remark is that the other person gets it).
  const online = useConnectivity((s) => s.online);
  // The thread scrolls to its newest line as it grows, the way a conversation
  // should; skipped on the first load so expanding doesn't yank the page.
  const endRef = useRef<HTMLDivElement | null>(null);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await community.addAssignmentComment(
        token,
        classId,
        assignmentId,
        text,
        student,
      );
      setComments(updated.comments);
      onCountChanged?.(updated.comments.length);
      setDraft("");
      endRef.current?.scrollIntoView({ block: "nearest" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const left = await community.deleteAssignmentComment(token, classId, assignmentId, id);
      setComments(left.comments);
      onCountChanged?.(left.comments.length);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 6 }}>
      {comments === null ? (
        <p className="hint" style={{ margin: "4px 0" }}>
          {thread.error ? "This thread isn't saved on this device yet." : "Loading…"}
        </p>
      ) : (
        <>
          {comments?.length === 0 && (
            <p className="hint" style={{ margin: "4px 0" }}>
              Nothing said yet.
            </p>
          )}
          {comments?.map((c) => (
            <div
              key={c.id}
              className="row"
              style={{
                gap: 8,
                alignItems: "flex-start",
                padding: "4px 0",
                // The teacher's lines carry the class accent down their edge, so a
                // thread reads as a conversation with a side to it at a glance.
                borderLeft: c.from_teacher ? "2px solid var(--accent-community)" : "2px solid transparent",
                paddingLeft: 6,
              }}
            >
              <ClassAvatar name={c.author.display_name} size={24} url={c.author.avatar} />
              <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
                <span className="hint" style={{ margin: 0 }}>
                  <UserText>{c.author.display_name}</UserText> · {timeAgo(c.created_at)}
                </span>
                <span style={{ wordBreak: "break-word" }}>{c.body}</span>
              </span>
              {/* Only what the reader may actually delete. The × sat on every
                  line, so a student tapping it beside their teacher's remark got
                  a red "that comment isn't yours" on a child-facing screen — for
                  a control the app itself offered. `from_teacher` is "not written
                  by the thread's student", so in a student's own thread its
                  negation is exactly their own lines. */}
              {(isTeacher || !c.from_teacher) && (
                <button
                  className="text-btn"
                  onClick={() => void remove(c.id)}
                  disabled={busy || !online}
                  aria-label="Delete this comment"
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <div ref={endRef} />
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <input
              type="text"
              value={draft}
              placeholder={online ? placeholder : "You're offline — you can read, not reply"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void send();
              }}
              disabled={!online}
              style={{ flex: 1, minWidth: 0 }}
              aria-label={placeholder}
            />
            <button
              className="primary"
              onClick={() => void send()}
              disabled={busy || !draft.trim() || !online}
            >
              Send
            </button>
          </div>
        </>
      )}
      {error && <p className="status-bad">{error}</p>}
    </div>
  );
}
