/**
 * The class Stream — Google Classroom's front page for a class:
 *
 *   · the class code (teacher only, with tap-to-copy + retire-and-mint-new)
 *   · "Upcoming" — work that's due soon, linking through to Classwork
 *   · the feed: the teacher's announcements interleaved with "posted a new
 *     assignment" activity, newest first
 *
 * Announcements are the teacher's noticeboard, not a chat — students read the
 * stream but only the teacher writes to it (the server enforces this too).
 */
import { useState } from "react";
import {
  community,
  requiresRecording,
  type Assignment,
  type ClassroomDetail,
  type StreamPost,
} from "../api/community.ts";
import { timeAgo } from "../community/timeago.ts";
import { ClassAvatar, NoteIcon, localToday } from "./shared.tsx";

export function StreamTab({
  token,
  cls,
  isTeacher,
  onChanged,
  onOpenClasswork,
}: {
  token: string;
  cls: ClassroomDetail;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  /** Jump to the Classwork tab (an assignment in the stream is a pointer, not
   *  the thing itself — the work lives on Classwork, as in Google Classroom). */
  onOpenClasswork: () => void;
}) {
  // One feed out of two sources: announcements and assignment postings, merged
  // on their timestamps, newest first.
  type StreamItem =
    | { kind: "post"; at: string; post: StreamPost }
    | { kind: "assignment"; at: string; assignment: Assignment };
  const items: StreamItem[] = [
    ...(cls.posts ?? []).map((post): StreamItem => ({ kind: "post", at: post.created_at, post })),
    ...cls.assignments.map(
      (assignment): StreamItem => ({ kind: "assignment", at: assignment.created_at, assignment }),
    ),
  ].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));

  return (
    <>
      {/* The code is the teacher's to hand out — students never see it. */}
      {isTeacher && cls.code && (
        <div className="panel">
          <CodeShare code={cls.code} token={token} classId={cls.id} onRefreshed={onChanged} />
        </div>
      )}

      <UpcomingCard cls={cls} isTeacher={isTeacher} onOpenClasswork={onOpenClasswork} />

      {isTeacher && <AnnouncementComposer token={token} classId={cls.id} onPosted={onChanged} />}

      <div className="panel">
        {items.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {isTeacher
              ? "Nothing here yet — announce something, or post the first assignment on Classwork."
              : "Nothing here yet. Check back soon!"}
          </p>
        )}
        {items.map((item) =>
          item.kind === "post" ? (
            <AnnouncementRow
              key={`p${item.post.id}`}
              token={token}
              classId={cls.id}
              post={item.post}
              isTeacher={isTeacher}
              onChanged={onChanged}
            />
          ) : (
            <button
              key={`a${item.assignment.id}`}
              className="stream-item stream-item-link"
              onClick={onOpenClasswork}
            >
              <span className="stream-item-icon" aria-hidden="true">
                <NoteIcon />
              </span>
              <span className="stream-item-main">
                <span className="stream-item-head">
                  {item.assignment.author.display_name} posted a new assignment ·{" "}
                  {timeAgo(item.assignment.created_at)}
                </span>
                <span className="stream-item-title">
                  {item.assignment.title}
                  {item.assignment.due_at && <span className="hint"> · Due {item.assignment.due_at}</span>}
                </span>
              </span>
              <span className="assignment-piece-go" aria-hidden="true">
                ›
              </span>
            </button>
          ),
        )}
      </div>
    </>
  );
}

/** Work that's coming due, soonest first — the student's "what do I owe"
 *  glance. Students only see what they still owe; the teacher sees everything
 *  with a date that hasn't passed. */
function UpcomingCard({
  cls,
  isTeacher,
  onOpenClasswork,
}: {
  cls: ClassroomDetail;
  isTeacher: boolean;
  onOpenClasswork: () => void;
}) {
  const today = localToday();
  const outstanding = (a: Assignment) =>
    isTeacher || !(requiresRecording(a) ? a.submitted : a.done);
  const upcoming = cls.assignments
    .filter((a) => a.due_at && a.due_at >= today && outstanding(a))
    .sort((x, y) => ((x.due_at ?? "") < (y.due_at ?? "") ? -1 : 1))
    .slice(0, 3);

  return (
    <div className="panel">
      <div className="row">
        <strong>Upcoming</strong>
        <button className="text-btn" onClick={onOpenClasswork}>
          View all
        </button>
      </div>
      {upcoming.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          No work due soon.
        </p>
      ) : (
        upcoming.map((a) => (
          <button key={a.id} className="upcoming-row" onClick={onOpenClasswork}>
            <span className="upcoming-due mono">{a.due_at}</span>
            <span className="upcoming-title">{a.title}</span>
          </button>
        ))
      )}
    </div>
  );
}

/** The teacher's "Announce something to your class" box. */
function AnnouncementComposer({
  token,
  classId,
  onPosted,
}: {
  token: string;
  classId: number;
  onPosted: (updated: ClassroomDetail) => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      onPosted(await community.addClassPost(token, classId, body.trim()));
      setBody("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Announce something to your class"
        rows={2}
        maxLength={2000}
      />
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="primary" disabled={busy || !body.trim()} onClick={post}>
          {busy ? "Posting…" : "Post"}
        </button>
      </div>
    </div>
  );
}

/** One announcement in the feed; the teacher can take it down. */
function AnnouncementRow({
  token,
  classId,
  post,
  isTeacher,
  onChanged,
}: {
  token: string;
  classId: number;
  post: StreamPost;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      onChanged(await community.deleteClassPost(token, classId, post.id));
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="stream-item">
      <ClassAvatar name={post.author.display_name} size={36} url={post.author.avatar} />
      <span className="stream-item-main">
        <span className="stream-item-head">
          {post.author.display_name} · {timeAgo(post.created_at)}
        </span>
        <p className="stream-item-body">{post.body}</p>
      </span>
      {isTeacher && (
        <button className="text-btn danger" onClick={remove} disabled={busy} aria-label="Remove">
          ✕
        </button>
      )}
    </div>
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
    <div>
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
