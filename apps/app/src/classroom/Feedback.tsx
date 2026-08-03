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
 */
import { useEffect, useRef, useState } from "react";
import { community, type AssignmentComment } from "../api/community.ts";
import { timeAgo } from "../community/timeago.ts";
import { ClassAvatar } from "./shared.tsx";

export function FeedbackThread({
  token,
  classId,
  assignmentId,
  student,
  placeholder,
  onCountChanged,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  /** Whose thread — the teacher names a student; a student omits it. */
  student?: string;
  placeholder: string;
  /** Lets the card badge update without re-reading the whole class. */
  onCountChanged?: (count: number) => void;
}) {
  const [comments, setComments] = useState<AssignmentComment[] | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The thread scrolls to its newest line as it grows, the way a conversation
  // should; skipped on the first load so expanding doesn't yank the page.
  const endRef = useRef<HTMLDivElement | null>(null);
  const loadedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setComments(null);
    community
      .assignmentComments(token, classId, assignmentId, student)
      .then((t) => {
        if (cancelled) return;
        setComments(t.comments);
        loadedRef.current = true;
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, classId, assignmentId, student]);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const thread = await community.addAssignmentComment(
        token,
        classId,
        assignmentId,
        text,
        student,
      );
      setComments(thread.comments);
      onCountChanged?.(thread.comments.length);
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
      {comments === null && !error ? (
        <p className="hint" style={{ margin: "4px 0" }}>
          Loading…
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
                  {c.author.display_name} · {timeAgo(c.created_at)}
                </span>
                <span style={{ wordBreak: "break-word" }}>{c.body}</span>
              </span>
              <button
                className="text-btn"
                onClick={() => void remove(c.id)}
                disabled={busy}
                aria-label="Delete this comment"
              >
                ×
              </button>
            </div>
          ))}
          <div ref={endRef} />
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <input
              type="text"
              value={draft}
              placeholder={placeholder}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void send();
              }}
              style={{ flex: 1, minWidth: 0 }}
              aria-label={placeholder}
            />
            <button className="primary" onClick={() => void send()} disabled={busy || !draft.trim()}>
              Send
            </button>
          </div>
        </>
      )}
      {error && <p className="status-bad">{error}</p>}
    </div>
  );
}
