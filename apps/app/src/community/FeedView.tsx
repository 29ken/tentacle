/**
 * The Community feed — posts, likes, comments, and the composer that shares a
 * practice run into it. Deferred behind a server flag (state/useFeedEnabled):
 * the tab that renders FeedView is hidden unless the server allows this
 * account, and nothing else in Community depends on it. PostCard is also what
 * a profile's Posts section and the signed-out preview draw.
 */
import { tf } from "../i18n.ts";
import { track } from "../analytics/track.ts";
import { useEffect, useState } from "react";
import { COMMENT_PAGE, community, type Post } from "../api/community.ts";
import { earliestId, prependEarlier, threadFromPage, type Thread } from "./commentThread.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { useHistory } from "../state/useHistory.ts";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { FormError } from "../ui/FormError.tsx";
import { Skeleton } from "../ui/Skeleton.tsx";
import { CommentIcon, HeartIcon } from "../ui/icons.tsx";
import { useConnectivity } from "../state/useConnectivity.ts";
import { progressLabel, runLabel, runToAttachment, scoreBand } from "./share.ts";
import { PROGRESS_ON_BY_DEFAULT, takeProgress } from "./progress.ts";
import { timeAgo } from "./timeago.ts";
import { Avatar } from "./Avatar.tsx";
import { UserText } from "./UserText.tsx";

// --- Feed ----------------------------------------------------------------------

interface Feed {
  posts: Post[];
  /** Everyone's newest posts, shown only when the timeline is empty. */
  discover: Post[];
}

export function FeedView({
  token,
  onOpenUser,
}: {
  token: string;
  onOpenUser: (username: string) => void;
}) {
  // Cached across tab switches (the tab remounts on every visit); a reopen within
  // a minute paints instantly, and only refetches when stale or pulled to refresh.
  const { data, error, loading, refresh, setData } = useCachedResource<Feed>(
    `community:feed:${token}`,
    async () => {
      const r = await community.feed(token);
      // An empty timeline still shows everyone's newest posts, so a fresh account
      // has something to react to (and people to tap into).
      let discover: Post[] = [];
      if (r.posts.length === 0) {
        const rec = await community.recentPosts(token).catch(() => null);
        discover = rec?.posts ?? [];
      }
      return { posts: r.posts, discover };
    },
  );

  const online = useConnectivity((s) => s.online);
  const posts = data?.posts ?? null;
  const discover = data?.discover ?? [];

  const patchPost = (updated: Post) =>
    setData((d) =>
      d ? { ...d, posts: d.posts.map((p) => (p.id === updated.id ? updated : p)) } : d!,
    );
  const dropPost = (id: number) =>
    setData((d) => (d ? { ...d, posts: d.posts.filter((p) => p.id !== id) } : d!));

  return (
    <PullToRefresh onRefresh={refresh}>
      {online && <Composer token={token} onPosted={refresh} />}
      {!online ? (
        <div className="panel">
          <p className="hint" style={{ margin: 0 }}>
            ⚠ You&apos;re offline — the community feed needs a connection. Reconnect to see and
            share posts.
          </p>
        </div>
      ) : (
        error && (
          <div className="panel">
            <p className="form-error">{error}</p>
          </div>
        )
      )}
      {loading && (
        <div className="panel">
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ display: "flex", gap: 12, padding: "12px 0" }}>
              <Skeleton style={{ width: 40, height: 40, borderRadius: "50%", flex: "none" }} />
              <div style={{ flex: 1, display: "grid", gap: 8, alignContent: "start" }}>
                <Skeleton style={{ height: 12, width: "40%" }} />
                <Skeleton style={{ height: 12, width: "85%" }} />
                <Skeleton style={{ height: 12, width: "65%" }} />
              </div>
            </div>
          ))}
        </div>
      )}
      {posts && posts.length > 0 && (
        <div className="panel">
          {posts.map((p) => (
            <PostCard
              key={p.id}
              post={p}
              token={token}
              onChanged={patchPost}
              onDeleted={dropPost}
              onOpenUser={onOpenUser}
            />
          ))}
        </div>
      )}
      {posts && posts.length === 0 && (
        <>
          <div className="panel">
            <p className="hint" style={{ margin: 0 }}>
              Your feed is empty — find players to follow under <strong>Players</strong>, or
              share your first run above.
            </p>
          </div>
          {discover.length > 0 && (
            <div className="panel">
              <div className="row">
                <strong>New on Tentacle</strong>
              </div>
              {discover.map((p) => (
                <PostCard key={p.id} post={p} token={token} onOpenUser={onOpenUser} />
              ))}
            </div>
          )}
        </>
      )}
    </PullToRefresh>
  );
}

function Composer({ token, onPosted }: { token: string; onPosted: () => void }) {
  const runs = useHistory((s) => s.runs);
  const [caption, setCaption] = useState("");
  const [runId, setRunId] = useState<string>("");
  const [withProgress, setWithProgress] = useState(PROGRESS_ON_BY_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recent = runs.slice(0, 12);
  const chosen = recent.find((r) => r.id === runId) ?? null;
  // Computed against the WHOLE history, not just the 12 runs the picker offers —
  // the comparison take is weeks back and would fall outside that window.
  const progress = chosen ? takeProgress(runs, chosen) : null;

  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      const attachment = chosen
        ? runToAttachment(chosen, withProgress ? runs : undefined)
        : null;
      await community.createPost(token, caption, attachment);
      track("community_post_created", {
        has_attachment: chosen != null,
        has_progress: attachment?.progress != null,
      });
      setCaption("");
      setRunId("");
      onPosted();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <textarea
        className="composer-input"
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        placeholder="Share what you're practicing…"
        rows={2}
        maxLength={500}
      />
      {recent.length > 0 && (
        <select
          className="composer-run"
          value={runId}
          onChange={(e) => setRunId(e.target.value)}
          aria-label="Attach a practice run"
        >
          <option value="">No run attached</option>
          {recent.map((r) => (
            <option key={r.id} value={r.id}>
              {runLabel(r)}
            </option>
          ))}
        </select>
      )}
      {chosen && progress && (
        <label className="row" style={{ gap: 8, marginTop: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={withProgress}
            onChange={(e) => setWithProgress(e.target.checked)}
          />
          {/* Show the exact line that will be posted — a progress claim about your
              own playing shouldn't be a surprise after you tap Share. */}
          <span className="hint" style={{ margin: 0 }}>
            Show progress: {progressLabel(Math.round(chosen.overall * 10) / 10, progress)}
          </span>
        </label>
      )}
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ justifyContent: "flex-end", marginTop: 10 }}>
        <button
          className="primary"
          disabled={busy || (!caption.trim() && !chosen)}
          onClick={share}
        >
          {busy ? "Sharing…" : "Share"}
        </button>
      </div>
    </div>
  );
}

// --- Post card --------------------------------------------------------------------

export function PostCard({
  post,
  token,
  readOnly = false,
  onChanged,
  onDeleted,
  onOpenUser,
}: {
  post: Post;
  token: string | null;
  readOnly?: boolean;
  onChanged?: (post: Post) => void;
  onDeleted?: (id: number) => void;
  onOpenUser?: (username: string) => void;
}) {
  const [showComments, setShowComments] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reported, setReported] = useState(false);

  const reportPost = async () => {
    setMenuOpen(false);
    if (!token) return;
    try {
      await community.report(token, "post", post.id, "inappropriate");
      setReported(true);
    } catch {
      /* ignore */
    }
  };

  const blockAuthor = async () => {
    setMenuOpen(false);
    if (!token) return;
    try {
      await community.blockUser(token, post.author.username);
      onDeleted?.(post.id);
    } catch {
      /* ignore */
    }
  };

  const toggleLike = async () => {
    if (!token || !onChanged) return;
    try {
      const updated = post.liked_by_me
        ? await community.unlike(token, post.id)
        : await community.like(token, post.id);
      onChanged(updated);
    } catch {
      /* a missed like isn't worth an error banner */
    }
  };

  const remove = async () => {
    if (!token || !onDeleted) return;
    // A native dialog never enters the DOM the live translator watches, so the question
    // is looked up here; the dictionaries already carry it.
    if (!window.confirm(tf("Delete this post?", {}))) return;
    try {
      await community.deletePost(token, post.id);
      onDeleted(post.id);
    } catch {
      /* ignore */
    }
  };

  return (
    <article className="post">
      <header className="post-head">
        <button
          className="post-author"
          onClick={() => onOpenUser?.(post.author.username)}
          disabled={!onOpenUser}
        >
          <Avatar name={post.author.display_name} size={36} url={post.author.avatar} />
          <span className="post-names">
            <span className="post-display" translate="no">
              {post.author.display_name}
            </span>
            <span className="post-handle mono">
              <UserText>@{post.author.username}</UserText> · {timeAgo(post.created_at)}
            </span>
          </span>
        </button>
        {post.is_mine && !readOnly && (
          <button className="text-btn" onClick={remove} aria-label="Delete post">
            Delete
          </button>
        )}
        {!post.is_mine && !readOnly && token && (
          <div style={{ position: "relative" }}>
            <button
              className="text-btn"
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Post options"
            >
              ⋯
            </button>
            {menuOpen && (
              <div
                role="menu"
                style={{
                  position: "absolute",
                  right: 0,
                  top: "100%",
                  zIndex: 20,
                  minWidth: 180,
                  padding: 4,
                  borderRadius: 10,
                  // --md-sys-color-* is not a name this app defines (the tokens are
                  // --md-*), so this menu drew with no background and no border —
                  // the list floated over the post it belongs to.
                  background: "var(--md-surface-container-high, var(--md-surface))",
                  border: "1px solid var(--md-outline-variant)",
                  boxShadow: "0 6px 20px rgba(0,0,0,.22)",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <button
                  className="text-btn"
                  role="menuitem"
                  style={{ textAlign: "left", padding: "9px 12px" }}
                  onClick={reportPost}
                  disabled={reported}
                >
                  {reported ? "Reported ✓" : "Report post"}
                </button>
                <button
                  className="text-btn"
                  role="menuitem"
                  style={{ textAlign: "left", padding: "9px 12px", color: "var(--md-sys-color-error)" }}
                  onClick={blockAuthor}
                >
                  Block @<UserText>{post.author.username}</UserText>
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {post.caption && <p className="post-caption">{post.caption}</p>}

      {post.piece_title && (
        <div className="post-run">
          <span className="post-piece" translate="no">
            {post.piece_title}
          </span>
          {post.kind && (
            <span className={`grade-tag ${post.kind === "live" ? "grade-green" : "grade-yellow"}`}>
              {post.kind}
            </span>
          )}
          {post.score != null && (
            <span className={`chip grade-${scoreBand(post.score)} post-score`}>
              {Math.round(post.score)}
            </span>
          )}
        </div>
      )}

      {/* Styling for these two lines stays on `hint` deliberately: styles.css is the
          ui-theme section's file, so a community change must not reach into it. */}
      {post.piece_title && (post.grades || post.bpm != null) && (
        // What the score is made of. A bare "88" is unreadable — 88 at 60bpm and 88
        // at 120bpm are different achievements, and the note split says which kind.
        <p className="hint" style={{ margin: "6px 0 0" }}>
          {[
            post.grades && `${post.grades.green} green`,
            post.grades && post.grades.yellow > 0 && `${post.grades.yellow} yellow`,
            post.grades && post.grades.red > 0 && `${post.grades.red} red`,
            post.bpm != null && `♩=${post.bpm}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}

      {post.progress && (
        <p className="hint" style={{ margin: "6px 0 0", fontWeight: 600 }}>
          {progressLabel(post.score, post.progress)}
        </p>
      )}

      {!readOnly && (
        <div className="post-actions">
          <button
            className={["icon-action", post.liked_by_me ? "liked" : ""].join(" ")}
            onClick={toggleLike}
            aria-pressed={post.liked_by_me}
            aria-label={post.liked_by_me ? "Unlike" : "Like"}
          >
            <HeartIcon filled={post.liked_by_me} />
            {post.like_count > 0 && <span>{post.like_count}</span>}
          </button>
          <button
            className="icon-action"
            onClick={() => setShowComments((s) => !s)}
            aria-expanded={showComments}
            aria-label="Comments"
          >
            <CommentIcon />
            {post.comment_count > 0 && <span>{post.comment_count}</span>}
          </button>
        </div>
      )}

      {showComments && token && (
        <Comments
          postId={post.id}
          token={token}
          onAdded={() => onChanged?.({ ...post, comment_count: post.comment_count + 1 })}
          onOpenUser={onOpenUser}
        />
      )}
    </article>
  );
}

function Comments({
  postId,
  token,
  onAdded,
  onOpenUser,
}: {
  postId: number;
  token: string;
  onAdded: () => void;
  onOpenUser?: (username: string) => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  // Read with the token, always: the thread used to be fetched anonymously, and
  // the server's answer to an anonymous read is the global feed verdict (a 503 for
  // an allowlisted tester while the feed is off) with no block filter — so a
  // blocked author's lines came back on every read the app made, and a failure
  // rendered as an empty thread under a card that said "3 comments". The error is
  // shown now, and a stale response is dropped if the post changed underneath.
  useEffect(() => {
    let cancelled = false;
    setThread(null);
    setError(null);
    community
      .comments(postId, token, { limit: COMMENT_PAGE })
      .then((r) => {
        if (!cancelled) setThread(threadFromPage(r.comments, COMMENT_PAGE));
      })
      .catch((err) => {
        if (cancelled) return;
        setThread({ comments: [], more: false });
        setError((err as Error).message || "Couldn't load the comments.");
      });
    return () => {
      cancelled = true;
    };
  }, [postId, token]);

  const showEarlier = async () => {
    if (!thread || loadingEarlier) return;
    const beforeId = earliestId(thread);
    if (beforeId === undefined) return;
    setLoadingEarlier(true);
    try {
      const r = await community.comments(postId, token, { limit: COMMENT_PAGE, beforeId });
      setThread((t) => (t ? prependEarlier(t, r.comments, COMMENT_PAGE) : t));
    } catch (err) {
      setError((err as Error).message || "Couldn't load the comments.");
    } finally {
      setLoadingEarlier(false);
    }
  };

  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const c = await community.addComment(token, postId, text.trim());
      setThread((t) => ({ comments: [...(t?.comments ?? []), c], more: t?.more ?? false }));
      // One more than the card said, not the page length: the page is the newest
      // fifty of a thread that may be far longer.
      onAdded();
      setText("");
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="post-comments">
      {error && <FormError>{error}</FormError>}
      {thread?.more && (
        <button className="text-btn" onClick={showEarlier} disabled={loadingEarlier}>
          Show earlier comments
        </button>
      )}
      {(thread?.comments ?? []).map((c) => (
        <p key={c.id} className="post-comment">
          <button
            className="comment-author mono"
            translate="no"
            onClick={() => onOpenUser?.(c.author.username)}
          >
            @{c.author.username}
          </button>{" "}
          {c.text}
        </p>
      ))}
      <div className="comment-box">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="Add a comment…"
          maxLength={300}
        />
        <button className="text-btn" onClick={add} disabled={busy || !text.trim()}>
          Post
        </button>
      </div>
    </div>
  );
}
