/**
 * The class Stream — laid out like Google Classroom's front page for a class:
 * a narrow rail on the left carrying the class code and what's due next, beside
 * the feed itself.
 *
 *   · the class code (teacher only) — tap to copy, ⋮ for display-large and
 *     retire-and-mint-new
 *   · "Upcoming" — work that's due soon, linking through to Classwork
 *   · the feed: the teacher's announcements interleaved with "posted a new
 *     assignment" activity, newest first, one card each
 *
 * The rail stacks above the feed on a phone and sits beside it once there's
 * width for two columns (iPad landscape and up).
 *
 * Announcements are the teacher's noticeboard, not a chat — students read the
 * stream but only the teacher writes to it (the server enforces this too).
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  community,
  requiresRecording,
  type Assignment,
  type ClassroomDetail,
  type StreamPost,
} from "../api/community.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { timeAgo } from "../community/timeago.ts";
import { UserText } from "../community/UserText.tsx";
import { useDismissOnEscape } from "../community/useDismissOnEscape.ts";
import {
  ClassAvatar,
  ExpandIcon,
  MoreIcon,
  NoteIcon,
  PencilIcon,
  PlusIcon,
  StreamArt,
  localToday,
} from "./shared.tsx";

export function StreamTab({
  token,
  cls,
  isTeacher,
  onChanged,
  onOpenClasswork,
  onCreateAssignment,
}: {
  token: string;
  cls: ClassroomDetail;
  isTeacher: boolean;
  onChanged: (updated: ClassroomDetail) => void;
  /** Jump to the Classwork tab (an assignment in the stream is a pointer, not
   *  the thing itself — the work lives on Classwork, as in Google Classroom). */
  onOpenClasswork: () => void;
  /** Jump to Classwork with the assignment composer already open — the second
   *  action beside "New announcement" (where Google Classroom puts "Repost"). */
  onCreateAssignment?: () => void;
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

  const [composing, setComposing] = useState(false);

  return (
    <div className="stream-layout">
      <aside className="stream-rail">
        {/* The code is the teacher's to hand out — students never see it. */}
        {isTeacher && cls.code && (
          <CodeCard
            code={cls.code}
            className={cls.name}
            token={token}
            classId={cls.id}
            onRefreshed={onChanged}
          />
        )}
        <UpcomingCard cls={cls} isTeacher={isTeacher} onOpenClasswork={onOpenClasswork} />
      </aside>

      <div className="stream-main">
        {isTeacher &&
          (composing ? (
            <AnnouncementComposer
              token={token}
              classId={cls.id}
              onDone={(updated) => {
                if (updated) onChanged(updated);
                setComposing(false);
              }}
            />
          ) : (
            <div className="stream-actions">
              <button className="tonal" onClick={() => setComposing(true)}>
                <PencilIcon />
                New announcement
              </button>
              {onCreateAssignment && (
                <button className="text-btn stream-action-alt" onClick={onCreateAssignment}>
                  <PlusIcon />
                  New assignment
                </button>
              )}
            </div>
          ))}

        {items.length === 0 ? (
          <div className="panel stream-empty">
            <StreamArt />
            <div className="stream-empty-text">
              <h3>
                {isTeacher ? "This is where you can talk to your class" : "Nothing here yet"}
              </h3>
              <p className="hint">
                {isTeacher
                  ? "Use the stream to share announcements, post assignments, and answer your students' questions."
                  : "Your teacher's announcements and new assignments will show up here."}
              </p>
            </div>
          </div>
        ) : (
          items.map((item) =>
            item.kind === "post" ? (
              <AnnouncementCard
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
                className="panel stream-card stream-card-link"
                onClick={onOpenClasswork}
              >
                <span className="stream-item-icon" aria-hidden="true">
                  <NoteIcon />
                </span>
                <span className="stream-card-main">
                  <span className="stream-card-head">
                    <UserText>{item.assignment.author.display_name}</UserText> posted a new
                    assignment ·{" "}
                    {timeAgo(item.assignment.created_at)}
                  </span>
                  <span className="stream-card-title" translate="no">
                    {item.assignment.title}
                    {item.assignment.due_at && (
                      <span className="hint"> · Due {item.assignment.due_at}</span>
                    )}
                  </span>
                </span>
                <span className="assignment-piece-go" aria-hidden="true">
                  ›
                </span>
              </button>
            ),
          )
        )}
      </div>
    </div>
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
    <div className="panel rail-card">
      <h3 className="rail-card-title">Upcoming</h3>
      {upcoming.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          No work due soon
        </p>
      ) : (
        upcoming.map((a) => (
          <button key={a.id} className="upcoming-row" onClick={onOpenClasswork}>
            <span className="upcoming-due mono">{a.due_at}</span>
            <span className="upcoming-title" translate="no">
              {a.title}
            </span>
          </button>
        ))
      )}
      {/* Google Classroom parks "View all" in the card's bottom-right corner. */}
      <div className="rail-card-foot">
        <button className="text-btn" onClick={onOpenClasswork}>
          View all
        </button>
      </div>
    </div>
  );
}

/** The teacher's announcement box — opened from the "New announcement" pill, so
 *  the stream isn't fronted by an empty text field the way it used to be. */
function AnnouncementComposer({
  token,
  classId,
  onDone,
}: {
  token: string;
  classId: number;
  onDone: (updated: ClassroomDetail | null) => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An announcement only means anything once the class can see it, so there's
  // nothing to gain from letting it be "posted" into a queue on the teacher's phone.
  const online = useConnectivity((s) => s.online);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await community.addClassPost(token, classId, body.trim()));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="panel stream-composer">
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Announce something to your class"
        rows={3}
        maxLength={2000}
        autoFocus
      />
      {!online && (
        <p className="hint" style={{ margin: "4px 0 0" }}>
          You're offline — post this once you're back on.
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="text-btn" onClick={() => onDone(null)} disabled={busy}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={busy || !body.trim() || !online}
          onClick={() => void post()}
        >
          {busy ? "Posting…" : "Post"}
        </button>
      </div>
    </div>
  );
}

/** One announcement in the feed; the teacher can take it down. */
function AnnouncementCard({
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
    <article className="panel stream-card">
      <ClassAvatar name={post.author.display_name} size={40} url={post.author.avatar} />
      <div className="stream-card-main">
        <span className="stream-card-head">
          <strong className="stream-card-author" translate="no">
            {post.author.display_name}
          </strong>{" "}
          ·{" "}
          {timeAgo(post.created_at)}
        </span>
        <p className="stream-item-body">{post.body}</p>
      </div>
      {isTeacher && (
        <button className="text-btn danger" onClick={remove} disabled={busy} aria-label="Remove">
          ✕
        </button>
      )}
    </article>
  );
}

/** The join code, as its own rail card: the code reads large and copies on tap,
 *  and the ⋮ opens the two things a teacher does with it — throw it up on the
 *  wall for the room to read, or retire it and mint a new one (for when a code
 *  has been passed around past the students it was meant for). */
function CodeCard({
  code,
  className,
  token,
  classId,
  onRefreshed,
}: {
  code: string;
  className: string;
  token: string;
  classId: number;
  onRefreshed: (updated: ClassroomDetail) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const [display, setDisplay] = useState(false);
  // The enlarged code is a bare full-screen div whose only exit was a tap, so a
  // teacher on an iPad keyboard (or on VoiceOver/Switch Control) was stuck in it.
  useDismissOnEscape(() => setDisplay(false));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Reading and copying the code work offline (it came down with the class);
  // retiring it and minting a new one is a server act.
  const online = useConnectivity((s) => s.online);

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
      setMenu(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel rail-card">
      <div className="rail-card-head">
        <h3 className="rail-card-title">Class code</h3>
        <button
          className="rail-icon-btn"
          onClick={() => {
            setMenu(!menu);
            setConfirming(false);
          }}
          aria-label="Class code actions"
          aria-expanded={menu}
        >
          <MoreIcon />
        </button>
      </div>
      <div className="class-code-row">
        <button className="class-code-value mono" onClick={copy} aria-label="Copy the class code">
          {code}
        </button>
        <button
          className="rail-icon-btn"
          onClick={() => setDisplay(true)}
          aria-label="Display the code large"
        >
          <ExpandIcon />
        </button>
      </div>
      {copied && <p className="hint class-code-copied">Copied</p>}

      {menu && (
        <div className="rail-card-menu">
          <button className="text-btn" onClick={() => void copy()}>
            Copy code
          </button>
          <button
            className="text-btn"
            onClick={() => {
              setDisplay(true);
              setMenu(false);
            }}
          >
            Display code
          </button>
          {confirming ? (
            <>
              <p className="hint" style={{ margin: 0 }}>
                {online
                  ? "New code? The old one stops working."
                  : "You're offline — minting a new code needs a connection."}
              </p>
              <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
                <button className="text-btn" onClick={() => setConfirming(false)} disabled={busy}>
                  Cancel
                </button>
                <button
                  className="text-btn danger"
                  onClick={() => void refresh()}
                  disabled={busy || !online}
                >
                  {busy ? "…" : "Reset code"}
                </button>
              </div>
            </>
          ) : (
            <button className="text-btn" onClick={() => setConfirming(true)}>
              Reset code
            </button>
          )}
          {error && <p className="status-bad">{error}</p>}
        </div>
      )}

      {/* Through a portal: inside the card, the page's own stacking context
          leaves the code sitting UNDER the nav bar. */}
      {display &&
        createPortal(
          <div
            className="code-display"
            role="dialog"
            aria-label="Class code"
            onClick={() => setDisplay(false)}
          >
            <span className="code-display-class">{className}</span>
            <span className="code-display-value mono">{code}</span>
            <span className="code-display-hint">Tap anywhere, or press Esc, to close</span>
            {/* Something to actually reach: the overlay had no focusable child at
                all, so a keyboard or switch user had nothing to activate. */}
            <button className="text-btn" onClick={() => setDisplay(false)} autoFocus>
              Close
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
