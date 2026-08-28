import { track } from "../analytics/track.ts";
import { type CSSProperties, useEffect, useState } from "react";
import {
  community,
  type LeaderboardEntry,
  type LiveStudio,
  type Post,
  type PostComment,
  type Profile,
  type RepertoireItem,
  type StudioRoomState,
} from "../api/community.ts";
import {
  MAX_AUTH_STRIKES,
  clearAuthStrikes,
  noteAuthStrike,
  useCommunityAuth,
} from "../state/useCommunityAuth.ts";
import { formatPractisedTime, weekDayKeys } from "../state/studioTime.ts";
import { StudioRoom } from "../studio/StudioRoom.tsx";
import { ClassroomsTab, ClassroomScreen } from "../classroom/ClassroomsView.tsx";
import { DEFAULT_TTL, isFresh, readCache, useCachedResource, writeCache } from "../state/resourceCache.ts";
import { useHistory } from "../state/useHistory.ts";
import { ACHIEVEMENTS, type AchievementDef, type Tier } from "../state/achievements.ts";
import { levelFromXp } from "../state/quests.ts";
import { GlyphIcon } from "../quests/widgets.tsx";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { Skeleton } from "../ui/Skeleton.tsx";
import { type SelectOption } from "../ui/Select.tsx";
import { MultiSelect } from "../ui/MultiSelect.tsx";
import { CommentIcon, HeartIcon } from "../ui/icons.tsx";
import { acquireImage, type ImageSource } from "../ui/pickImage.ts";
import { ImageCropper } from "../ui/ImageCropper.tsx";
import { LibraryDetail, type RepertoireChange } from "../library/LibraryDetail.tsx";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { progressLabel, runLabel, runToAttachment, scoreBand } from "./share.ts";
import { PROGRESS_ON_BY_DEFAULT, takeProgress } from "./progress.ts";
import { timeAgo } from "./timeago.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { useFeedEnabled } from "../state/useFeedEnabled.ts";
import type { NotificationTarget } from "../notifications/render.ts";

/**
 * Public/friends studios are deferred while we watch what the backend costs:
 * browsing live rooms polls /studios/live every 15s per viewer, on top of the
 * owner-side heartbeat behind it, and nothing else in Community depends on it.
 * With this off the tab is just the practice-time board, so it's labelled
 * "Leaderboard". Flip to `true` to bring "Live now" back — the room UI, the API
 * client and the server routes are all still here, untouched.
 */
const LIVE_STUDIOS_ENABLED = false;

/** Which list a profile has drilled into; null = the profile itself. */
type FollowList = "followers" | "following" | null;

/** One profile on the drill-in stack, plus the list it was showing. */
interface ProfileFrame {
  user: string;
  list: FollowList;
}

/**
 * How deep the profile drill-in may go. Profiles link to profiles endlessly
 * (followers of followers), so unlike the app shell's pushed screens this one
 * really can run away; past this the oldest handle falls off the bottom.
 */
const MAX_PROFILE_DEPTH = 8;

/**
 * Community: follow other players and share practice results into a feed —
 * profiles, follows, likes, comments. Signed out, it shows a join/sign-in
 * panel plus the public "new on Tentacle" stream so there's something to see.
 */
export function CommunityView({
  initialTab = "feed",
  openTarget = null,
  onTargetOpened,
  onSignIn,
  onPlayScore,
  onOpenScales,
}: {
  /** Opening tab — "profile" when arriving from the Account header. */
  initialTab?: "feed" | "people" | "profile";
  /** Drill straight into a profile / class, when Community was opened by tapping
   *  a notification (or an OS push banner). Consumed once — see the effect. */
  openTarget?: NotificationTarget;
  /** Told once `openTarget` has been acted on, so backing out of the drilled-in
   *  screen returns to the tab instead of re-opening it. */
  onTargetOpened?: () => void;
  /** Open the Welcome screen — the single join/sign-in surface for the app. */
  onSignIn: () => void;
  /** Open a library score in the play view — used when a repertoire piece is
   *  tapped through into its sheet music (Play along live / Score a recording). */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Open the Scales tool. A class assignment can set a scale, and a scale has
   *  no sheet to open — the Scales tool is what generates and grades it. */
  onOpenScales?: () => void;
}) {
  const { token, user, setUser, signOut } = useCommunityAuth();
  const [tab, setTab] = useState<"feed" | "people" | "studios" | "classes" | "profile">(initialTab);
  // The feed is deferred (see state/useFeedEnabled.ts): hide its tab unless the
  // server allows this account, and land on Players wherever Feed would have shown.
  const feedOn = useFeedEnabled((s) => s.enabled);
  const shownTab = tab === "feed" && !feedOn ? "people" : tab;
  // Drill-in profiles (tapping an author/handle anywhere), deepest last; empty =
  // the tab view. A STACK rather than one handle because a profile leads to more
  // profiles — through its followers/following list, or a commenter on one of its
  // posts — and with a single slot the second one replaced the first, so Back
  // from it returned to the Community tab instead of the profile you came from.
  //
  // Each frame also carries which drill-in that profile was showing, so backing
  // out of a player you tapped in a followers list lands on THAT LIST, not on the
  // bare profile above it — one screen back means the screen you were on.
  const [viewing, setViewing] = useState<ProfileFrame[]>([]);
  const frame = viewing.length ? viewing[viewing.length - 1] : null;
  // Drill-in studio room (joining a live studio). null = the tab view.
  const [viewingStudio, setViewingStudio] = useState<string | null>(null);
  // Drill-in classroom (opening one of your classes). null = the tab view.
  const [viewingClass, setViewingClass] = useState<number | null>(null);

  // A notification tapped elsewhere in the app hands us a target; open it, then
  // report back so it's consumed. Signed out there is nothing to drill into, so
  // it's dropped rather than queued — the sign-in screen is the right landing.
  useEffect(() => {
    if (!openTarget || !token) return;
    if (openTarget.kind === "user") setViewing([{ user: openTarget.username, list: null }]);
    else if (openTarget.kind === "class") {
      setTab("classes");
      setViewingClass(openTarget.classId);
    } else if (openTarget.kind === "post") setTab("feed");
    onTargetOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTarget, token]);

  // Re-validate a restored session, but no more than once a minute — the tab
  // remounts on every visit, so an unconditional call here would hit the server
  // each time you hopped back into Community (the very refetch we're avoiding).
  // Within the TTL the cached check short-circuits; past it, the next entry
  // revalidates. Mirrors the 1-minute freshness used for the feed/profile data.
  useEffect(() => {
    if (!token) return;
    const key = `community:me:${token}`;
    if (isFresh(readCache(key), DEFAULT_TTL)) return;
    community
      .me(token)
      .then((p) => {
        writeCache(key, true); // stamp the validation time (the profile lives in the auth store)
        clearAuthStrikes(); // a good response clears any prior strike
        setUser(p);
      })
      .catch((e: Error) => {
        // A network/unreachable error is inconclusive — never sign out on it. And
        // a single auth rejection is no longer enough: a lone 401 from a server
        // cold-start (or a momentarily-wrong replica on a scaled backend) must not
        // discard a still-valid login. Sign out only once the server has rejected
        // the token on several consecutive re-validations (see noteAuthStrike).
        if (/sign in/i.test(e.message) && noteAuthStrike() >= MAX_AUTH_STRIKES) signOut();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (!token || !user) return <AuthPanel onSignIn={onSignIn} />;

  const openUser = (username: string) =>
    setViewing((s) =>
      s.length && s[s.length - 1].user === username
        ? s
        : [...s, { user: username, list: null }].slice(-MAX_PROFILE_DEPTH),
    );
  // The open profile reports its followers/following drill-in up so the frame
  // can replay it when the stack pops back to this profile.
  const noteFollowList = (list: FollowList) =>
    setViewing((s) =>
      s.length ? [...s.slice(0, -1), { ...s[s.length - 1], list }] : s,
    );
  const openStudio = (username: string) => setViewingStudio(username);

  // A drilled-in profile wins over an open class/studio: tapping a member from
  // either sets `viewing` on top, and its Back pops just the profile, landing
  // back on the class/studio it came from. (Checked class/studio-first before,
  // which silently swallowed those taps.)
  if (frame) {
    return (
      <ProfileView
        // Keyed by handle so the drill state INSIDE a profile belongs to that
        // profile. Without it, tapping a player from a followers list swapped
        // the handle under a still-open list and showed THEIR followers instead
        // of their profile. The remount is also what lets `initialFollowList`
        // put the list back when the stack pops.
        key={frame.user}
        username={frame.user}
        token={token}
        initialFollowList={frame.list}
        onFollowListChange={noteFollowList}
        onBack={() => setViewing((s) => s.slice(0, -1))}
        onOpenUser={openUser}
        onMeChanged={setUser}
        onPlayScore={onPlayScore}
      />
    );
  }

  if (viewingClass !== null) {
    return (
      <ClassroomScreen
        token={token}
        classId={viewingClass}
        onBack={() => setViewingClass(null)}
        onOpenUser={openUser}
        onPlayScore={onPlayScore}
        onOpenScales={onOpenScales}
      />
    );
  }

  if (viewingStudio) {
    return (
      <StudioRoomView
        username={viewingStudio}
        token={token}
        onBack={() => setViewingStudio(null)}
        onOpenUser={openUser}
      />
    );
  }

  return (
    <>
      {/* Profile is opened from the Account header, not a Community tab — so hide
          the tab bar when showing it (nothing in the bar would be selected). */}
      {shownTab !== "profile" && (
        <div className="segmented community-tabs" role="tablist">
          {(
            [
              ["feed", "Feed"],
              ["people", "Players"],
              ["studios", LIVE_STUDIOS_ENABLED ? "Studios" : "Leaderboard"],
              ["classes", "Classes"],
            ] as const
          )
            .filter(([id]) => id !== "feed" || feedOn)
            .map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={shownTab === id}
                className={["segment", shownTab === id ? "segment-active" : ""].join(" ")}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
        </div>
      )}

      {shownTab === "feed" && <FeedView token={token} onOpenUser={openUser} />}
      {shownTab === "people" && <PeopleView token={token} onOpenUser={openUser} />}
      {shownTab === "studios" && (
        <StudiosTab token={token} onOpenUser={openUser} onOpenStudio={openStudio} />
      )}
      {shownTab === "classes" && <ClassroomsTab token={token} onOpen={setViewingClass} />}
      {shownTab === "profile" && (
        <ProfileView
          username={user.username}
          token={token}
          onOpenUser={openUser}
          onMeChanged={setUser}
          onPlayScore={onPlayScore}
        />
      )}
    </>
  );
}

/** Profile picture when one is set, else an initial-letter tonal circle.
 *  Exported because the notifications inbox shows the same faces. */
export function Avatar({ name, size = 40, url }: { name: string; size?: number; url?: string }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: size * 0.44 }}
      aria-label={url ? `${name}'s profile picture` : undefined}
    >
      {url ? <img src={url} alt="" className="avatar-img" /> : letter}
    </span>
  );
}

// --- Auth ---------------------------------------------------------------------

/**
 * Signed-out Community: a short invite plus a "Sign in" button that opens the
 * Welcome screen — the app's single join/login surface. (We no longer duplicate
 * the account form here.) Below it, a taste of the public feed so there's
 * something to see, like Instagram's logged-out pages.
 */
function AuthPanel({ onSignIn }: { onSignIn: () => void }) {
  // Deferred feed: nothing public to tease while the server has it off (signed out,
  // the enabled check answers with the global verdict).
  const feedOn = useFeedEnabled((s) => s.enabled);
  const [preview, setPreview] = useState<Post[] | null>(null);

  useEffect(() => {
    if (!feedOn) {
      setPreview(null);
      return;
    }
    community
      .recentPosts(null)
      .then((r) => setPreview(r.posts.slice(0, 5)))
      .catch(() => setPreview(null));
  }, [feedOn]);

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>Join the community</strong>
        </div>
        <p className="hint">
          {feedOn
            ? "Follow other players, share what you're practicing, and cheer each other on. " +
              "Your practice history stays on this device unless you share a run."
            : "Follow other players, join studios and classes, and cheer each other on. " +
              "Your practice history stays on this device."}
        </p>
        <button className="primary" onClick={onSignIn}>
          Sign in
        </button>
      </div>

      {preview && preview.length > 0 && (
        <div className="panel">
          <div className="row">
            <strong>New on Tentacle</strong>
          </div>
          {preview.map((p) => (
            <PostCard key={p.id} post={p} token={null} readOnly />
          ))}
        </div>
      )}
    </>
  );
}

// --- Feed ----------------------------------------------------------------------

interface Feed {
  posts: Post[];
  /** Everyone's newest posts, shown only when the timeline is empty. */
  discover: Post[];
}

function FeedView({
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

function PostCard({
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
    if (!window.confirm("Delete this post?")) return;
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
            <span className="post-display">{post.author.display_name}</span>
            <span className="post-handle mono">
              @{post.author.username} · {timeAgo(post.created_at)}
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
                  background: "var(--md-sys-color-surface-container-high, var(--md-sys-color-surface))",
                  border: "1px solid var(--md-sys-color-outline-variant)",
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
                  Block @{post.author.username}
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {post.caption && <p className="post-caption">{post.caption}</p>}

      {post.piece_title && (
        <div className="post-run">
          <span className="post-piece">{post.piece_title}</span>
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
          onCountChanged={(n) => onChanged?.({ ...post, comment_count: n })}
          onOpenUser={onOpenUser}
        />
      )}
    </article>
  );
}

function Comments({
  postId,
  token,
  onCountChanged,
  onOpenUser,
}: {
  postId: number;
  token: string;
  onCountChanged: (count: number) => void;
  onOpenUser?: (username: string) => void;
}) {
  const [comments, setComments] = useState<PostComment[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    community
      .comments(postId)
      .then((r) => setComments(r.comments))
      .catch(() => setComments([]));
  }, [postId]);

  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const c = await community.addComment(token, postId, text.trim());
      const next = [...(comments ?? []), c];
      setComments(next);
      onCountChanged(next.length);
      setText("");
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="post-comments">
      {(comments ?? []).map((c) => (
        <p key={c.id} className="post-comment">
          <button className="comment-author mono" onClick={() => onOpenUser?.(c.author.username)}>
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

// --- People (search/discover) --------------------------------------------------------

function PeopleView({
  token,
  onOpenUser,
}: {
  token: string;
  onOpenUser: (username: string) => void;
}) {
  const [q, setQ] = useState("");
  const [dq, setDq] = useState(""); // debounced query that actually keys the fetch

  useEffect(() => {
    const t = window.setTimeout(() => setDq(q), 250); // debounce typing
    return () => window.clearTimeout(t);
  }, [q]);

  // Results cached per query so reopening Players (or retyping a recent query)
  // is instant; the empty-query "newest members" list is the common reopen.
  const { data, error, setData, refresh } = useCachedResource<Profile[]>(
    `community:people:${dq}`,
    () => community.searchUsers(dq, token).then((r) => r.users),
  );
  const users = data ?? [];

  const patch = (p: Profile) =>
    setData((us) => (us ?? []).map((u) => (u.username === p.username ? p : u)));

  return (
    <PullToRefresh onRefresh={refresh}>
      <div className="panel">
      <input
        type="search"
        className="people-search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search players by name or @handle…"
        autoCapitalize="none"
      />
      {error && <p className="form-error">{error}</p>}
      {users.map((u) => (
        <div className="person-row" key={u.username}>
          <button className="post-author" onClick={() => onOpenUser(u.username)}>
            <Avatar name={u.display_name} size={36} url={u.avatar} />
            <span className="post-names">
              <span className="post-display">{u.display_name}</span>
              <span className="post-handle mono">
                @{u.username} · {u.followers} follower{u.followers === 1 ? "" : "s"}
              </span>
            </span>
          </button>
          {!u.is_me && (
            <FollowButton token={token} profile={u} onChanged={patch} />
          )}
        </div>
      ))}
      {users.length === 0 && !error && (
        <p className="hint" style={{ margin: 0 }}>
          No players found{q ? ` for “${q}”` : " yet"}.
        </p>
      )}
      </div>
    </PullToRefresh>
  );
}

/** The Studios tab — live rooms to drop into, above the weekly practice-time
 *  leaderboard (Everyone, or just who you follow). One pull refreshes both.
 *  With LIVE_STUDIOS_ENABLED off the live half is gone (not fetched, not shown)
 *  and the tab is the leaderboard alone. */
function StudiosTab({
  token,
  onOpenUser,
  onOpenStudio,
}: {
  token: string;
  onOpenUser: (username: string) => void;
  onOpenStudio: (username: string) => void;
}) {
  const [scope, setScope] = useState<"global" | "friends">("global");

  const live = useCachedResource<LiveStudio[]>(
    "community:studios:live",
    () => community.liveStudios(token).then((r) => r.studios),
    { ttl: 15_000, enabled: LIVE_STUDIOS_ENABLED },
  );
  // The board covers the calendar week, so it's the viewer's own local Monday that
  // bounds it — the same first day the home screen's "This week" counts from. It's
  // part of the cache key too, so Monday starts a fresh board instead of showing
  // last week's cached total until the TTL lapses.
  const weekStart = weekDayKeys()[0];
  const board = useCachedResource<LeaderboardEntry[]>(
    `community:leaderboard:${scope}:${weekStart}`,
    () => community.leaderboard(token, scope, "week", weekStart).then((r) => r.entries),
  );
  const studios = live.data ?? [];
  const entries = board.data ?? [];
  // `enabled` only gates the mount fetch — refresh() would still hit the network,
  // so a pull must skip the live half too while studios are deferred.
  const refresh = () =>
    Promise.all([LIVE_STUDIOS_ENABLED ? live.refresh() : Promise.resolve(), board.refresh()]);

  return (
    <PullToRefresh onRefresh={refresh}>
      {LIVE_STUDIOS_ENABLED && (
        <div className="panel">
          <div className="row">
            <strong>Live now</strong>
          </div>
          {live.error && (
            <p className="hint" style={{ margin: 0 }}>
              Live studios aren't available yet — check back soon.
            </p>
          )}
          {!live.error && studios.length === 0 && (
            <p className="hint" style={{ margin: 0 }}>
              No one's practising live right now. Open yours from the Karaoke tab!
            </p>
          )}
          {studios.map((s) => (
            <button
              key={s.owner.username}
              className="live-studio-row"
              onClick={() => onOpenStudio(s.owner.username)}
            >
              <Avatar name={s.owner.display_name} size={40} url={s.owner.avatar} />
              <span className="post-names">
                <span className="post-display">
                  {s.owner.display_name}
                  {s.visibility === "friends" ? " · friends" : ""}
                </span>
                <span className="post-handle mono">
                  {s.on_break
                    ? "on a break"
                    : s.current_tool
                      ? `practising · ${s.current_tool}`
                      : "warming up"}{" "}
                  · {s.occupants} here
                </span>
              </span>
              <span className="live-dot" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="segmented" role="tablist">
          {(
            [
              ["global", "Everyone"],
              ["friends", "Following"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={scope === id}
              className={["segment", scope === id ? "segment-active" : ""].join(" ")}
              onClick={() => setScope(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="hint leaderboard-caption">Practice time · this week (resets Monday)</p>
        {board.error && (
          <p className="hint" style={{ margin: 0 }}>
            The leaderboard isn't available yet — check back soon.
          </p>
        )}
        {!board.error &&
          entries.map((e, i) => (
            <button
              key={e.username}
              className={["leaderboard-row", e.is_me ? "is-me" : ""].join(" ")}
              onClick={() => onOpenUser(e.username)}
            >
              <span className="leaderboard-rank">{i + 1}</span>
              <Avatar name={e.display_name} size={36} url={e.avatar} />
              <span className="post-names">
                <span className="post-display">{e.display_name}</span>
                <span className="post-handle mono">@{e.username}</span>
              </span>
              <span className="leaderboard-mins">{formatPractisedTime(e.minutes)}</span>
            </button>
          ))}
        {!board.error && entries.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {scope === "friends"
              ? "No one you follow has practised this week yet."
              : "No practice logged this week yet — be the first!"}
          </p>
        )}
      </div>
    </PullToRefresh>
  );
}

/** A visitor's view of a live studio: join on open, poll the room every few
 *  seconds, comment, and leave when you back out. */
function StudioRoomView({
  username,
  token,
  onBack,
  onOpenUser,
}: {
  username: string;
  token: string;
  onBack: () => void;
  onOpenUser: (username: string) => void;
}) {
  const [room, setRoom] = useState<StudioRoomState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    community
      .joinStudio(token, username)
      .then((r) => !cancelled && setRoom(r))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    const id = window.setInterval(() => {
      community
        .studioRoomHeartbeat(token, username)
        .then((r) => {
          if (!cancelled) {
            setRoom(r);
            setError(null);
          }
        })
        .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    }, 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      community.leaveStudio(token, username).catch(() => {});
    };
  }, [token, username]);

  const blocked = !!error && /private|sign in/i.test(error);
  const ended = !blocked && (!!error || (room != null && !room.live));

  return (
    <div className="panel">
      <div className="row studio-room-bar">
        <button className="text-btn" onClick={onBack}>
          ‹ Back
        </button>
        <strong>{room ? `${room.owner.display_name}'s studio` : "Studio"}</strong>
      </div>
      {blocked && (
        <p className="hint" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      {ended && (
        <p className="hint" style={{ margin: 0 }}>
          This session has ended.
        </p>
      )}
      {room && room.live && !error && (
        <StudioRoom
          room={room}
          onOpenUser={onOpenUser}
          onComment={async (text) => {
            const fresh = await community.addStudioComment(token, username, text);
            setRoom(fresh);
          }}
        />
      )}
    </div>
  );
}

/** The four states of an asymmetric follow, read off both directions of the edge:
 *
 *    you follow   they follow you   label
 *    ----------   ---------------   -----------
 *        no             no          Follow
 *        yes            no          Following
 *        no             yes         Follow back
 *        yes            yes         Friends       (mutual — same word the
 *                                                 friends-only studios use)
 *
 * Tapping always toggles YOUR half of the edge, so Friends → unfollow lands on
 * "Follow back" (they still follow you), never back to a bare "Follow". Their
 * button flips to Friends the next time they load your profile — there's no
 * push channel, and Instagram is no different.
 *
 * No "Requested" state: every account here is public, so a follow takes effect
 * immediately and is never pending approval.
 */
function followLabel(isFollowing: boolean, followsYou: boolean): string {
  if (isFollowing) return followsYou ? "Friends" : "Following";
  return followsYou ? "Follow back" : "Follow";
}

function FollowButton({
  token,
  profile,
  onChanged,
}: {
  token: string;
  profile: Profile;
  onChanged: (p: Profile) => void;
}) {
  const [busy, setBusy] = useState(false);
  const isFollowing = !!profile.is_following;
  // A server that predates the reverse edge omits it — degrade to Follow/Following.
  const followsYou = !!profile.follows_you;
  const toggle = async () => {
    setBusy(true);
    try {
      const updated = isFollowing
        ? await community.unfollow(token, profile.username)
        : await community.follow(token, profile.username);
      onChanged(updated);
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };
  return (
    // Filled while there's something to gain (Follow, Follow back), tonal once the
    // relationship is established (Following, Friends) — the Instagram weighting.
    <button className={isFollowing ? "tonal" : "primary"} onClick={toggle} disabled={busy}>
      {followLabel(isFollowing, followsYou)}
    </button>
  );
}

// --- Profile -----------------------------------------------------------------------

function ProfileView({
  username,
  token,
  onBack,
  onOpenUser,
  onMeChanged,
  onPlayScore,
  initialFollowList = null,
  onFollowListChange,
}: {
  username: string;
  token: string;
  /** Present when drilled in from elsewhere (shows a back row). */
  onBack?: () => void;
  onOpenUser: (username: string) => void;
  onMeChanged: (p: Profile) => void;
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Which list to open on mount — how a popped stack frame comes back showing it. */
  initialFollowList?: FollowList;
  /** Report the list up so the frame above can replay it. */
  onFollowListChange?: (list: FollowList) => void;
}) {
  const [editing, setEditing] = useState(false);
  // Deferred feed: with it off, a profile has no Posts section or posts count.
  const feedOn = useFeedEnabled((s) => s.enabled);
  // Tapping the followers/following count opens that list as a pushed screen;
  // null = the profile itself. Works for any profile (both lists are public).
  const [followList, setFollowListState] = useState<FollowList>(initialFollowList);
  const setFollowList = (list: FollowList) => {
    setFollowListState(list);
    onFollowListChange?.(list);
  };
  // The profile shows only the 3 newest posts until "See more" expands the list.
  const [showAllPosts, setShowAllPosts] = useState(false);
  // A repertoire piece tapped through to its sheet music; null = the profile. We
  // keep the whole item (not just the derived score) so its id is on hand for
  // removing it again from the detail view.
  const [viewingItem, setViewingItem] = useState<RepertoireItem | null>(null);

  // Profile + that player's posts, cached together and keyed by handle so drilling
  // between players (and reopening your own Profile tab) doesn't refetch every time.
  const { data, error, refresh, setData } = useCachedResource<{
    profile: Profile;
    posts: Post[];
    repertoire: RepertoireItem[];
  }>(`community:profile:${username}`, async () => {
    const profile = await community.getProfile(username, token);
    // Deferred feed: the Posts section is hidden, so don't ask for what the server
    // would 503 anyway.
    const posts = useFeedEnabled.getState().enabled
      ? await community.userPosts(username, token).then((r) => r.posts, () => [])
      : [];
    const repertoire = await community.repertoire(username).then((r) => r.repertoire, () => []);
    return { profile, posts, repertoire };
  });

  const profile = data?.profile ?? null;
  const posts = data?.posts ?? [];
  const repertoire = data?.repertoire ?? [];

  const setProfile = (p: Profile) =>
    setData((d) => ({ profile: p, posts: d?.posts ?? [], repertoire: d?.repertoire ?? [] }));
  const dropRepertoire = (id: number) =>
    setData((d) => (d ? { ...d, repertoire: d.repertoire.filter((r) => r.id !== id) } : d!));
  const addRepertoireItem = (item: RepertoireItem) =>
    setData((d) =>
      d ? { ...d, repertoire: [item, ...d.repertoire.filter((r) => r.id !== item.id)] } : d!,
    );
  // Keep the profile's repertoire list in step when a piece is added/removed from
  // its sheet-music view (the toggle in LibraryDetail).
  const onRepertoireChange = (change: RepertoireChange) =>
    change.type === "removed" ? dropRepertoire(change.id) : addRepertoireItem(change.item);

  // Keep the signed-in profile (header, account view) in step when this is you.
  useEffect(() => {
    if (profile?.is_me) onMeChanged(profile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const patchPost = (updated: Post) =>
    setData((d) =>
      d ? { ...d, posts: d.posts.map((p) => (p.id === updated.id ? updated : p)) } : d!,
    );
  const dropPost = (id: number) =>
    setData((d) => (d ? { ...d, posts: d.posts.filter((p) => p.id !== id) } : d!));

  // Tapping a repertoire piece opens its sheet music in the same notation view as
  // the Library tab, with a back control returning to the profile. A piece on your
  // own profile is already saved, so it shows as such and can be removed from here;
  // a piece on someone else's profile may not be in yours, so it offers to add it.
  if (viewingItem) {
    const mine = profile?.is_me ?? false;
    return (
      <LibraryDetail
        score={repertoireToScore(viewingItem)}
        onBack={() => setViewingItem(null)}
        onPractice={onPlayScore}
        backLabel="← Profile"
        savedRepertoireId={mine ? viewingItem.id : undefined}
        onRepertoireChange={mine ? onRepertoireChange : undefined}
      />
    );
  }

  // Followers / following drilled in from the profile's stat counts.
  if (followList) {
    return (
      <FollowListView
        username={username}
        displayName={profile?.display_name ?? username}
        kind={followList}
        token={token}
        onBack={() => setFollowList(null)}
        onOpenUser={onOpenUser}
      />
    );
  }

  if (error) {
    return (
      <div className="panel">
        {onBack && (
          <button className="text-btn" onClick={onBack}>
            ← Back
          </button>
        )}
        <p className="form-error">{error}</p>
      </div>
    );
  }
  if (!profile) {
    return (
      <div className="panel">
        <p className="hint" style={{ margin: 0 }}>
          Loading profile…
        </p>
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={refresh}>
      {/* The whole profile is one card; sections within are split by thin rules. */}
      <div className="panel profile-card">
        {onBack && (
          <button className="text-btn" onClick={onBack} style={{ marginBottom: 10 }}>
            ← Back
          </button>
        )}
        <div className="profile-head">
          <Avatar name={profile.display_name} size={56} url={profile.avatar} />
          <div className="post-names">
            <span className="profile-name">{profile.display_name}</span>
            <span className="post-handle mono">@{profile.username}</span>
            {profile.instrument && (
              <span className="profile-instruments">
                {splitInstruments(profile.instrument).map((name) => (
                  <span key={name} className="grade-tag grade-green profile-instrument">
                    {name}
                  </span>
                ))}
              </span>
            )}
          </div>
          {profile.is_me ? (
            <button className="tonal" onClick={() => setEditing((e) => !e)}>
              {editing ? "Close" : "Edit profile"}
            </button>
          ) : (
            <FollowButton token={token} profile={profile} onChanged={setProfile} />
          )}
        </div>
        {profile.bio && <p className="post-caption">{profile.bio}</p>}
        <div className="profile-stats mono">
          {feedOn && (
            <span>
              <strong>{profile.posts}</strong> posts
            </span>
          )}
          <button
            type="button"
            className="profile-stat-btn"
            onClick={() => setFollowList("followers")}
          >
            <strong>{profile.followers}</strong> followers
          </button>
          <button
            type="button"
            className="profile-stat-btn"
            onClick={() => setFollowList("following")}
          >
            <strong>{profile.following}</strong> following
          </button>
        </div>
        <p className="hint profile-meta" style={{ margin: "6px 0 0" }}>
          Level {levelFromXp(profile.xp ?? 0).level} · Joined {joinedLabel(profile.created_at)}
        </p>
        {editing && profile.is_me && (
          <EditProfile
            token={token}
            profile={profile}
            onSaved={(p) => {
              setProfile(p);
              onMeChanged(p);
              setEditing(false);
            }}
          />
        )}
        <ProfileBadges
          badges={profile.badges ?? []}
          featured={profile.featured_badges ?? []}
          isMe={profile.is_me}
          token={token}
          onChanged={setProfile}
        />

        <ProfileRepertoire
          items={repertoire}
          isMe={profile.is_me}
          token={token}
          onRemoved={dropRepertoire}
          onOpen={(item) => setViewingItem(item)}
        />

        {feedOn && (
          <section className="profile-section">
            <strong>Posts</strong>
            {posts.length > 0 ? (
              <>
                <div className="profile-posts">
                  {(showAllPosts ? posts : posts.slice(0, 3)).map((p) => (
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
                {!showAllPosts && posts.length > 3 && (
                  <button
                    className="text-btn"
                    onClick={() => setShowAllPosts(true)}
                    style={{ marginTop: 8 }}
                  >
                    See more ({posts.length - 3})
                  </button>
                )}
              </>
            ) : (
              <p className="hint" style={{ margin: "6px 0 0" }}>
                {profile.is_me
                  ? "Nothing shared yet — post a practice run from the Feed tab."
                  : "No posts yet."}
              </p>
            )}
          </section>
        )}
      </div>
    </PullToRefresh>
  );
}

/** A player's followers, or the players they follow — a tappable list that
 *  drills into each profile, with inline follow/unfollow. Available on any
 *  profile, since both lists are public reads keyed by handle. */
function FollowListView({
  username,
  displayName,
  kind,
  token,
  onBack,
  onOpenUser,
}: {
  username: string;
  displayName: string;
  kind: "followers" | "following";
  token: string;
  onBack: () => void;
  onOpenUser: (username: string) => void;
}) {
  // Cached + keyed by handle so reopening the same list (or pulling back to it)
  // paints instantly, mirroring the rest of Community's resource caching.
  const { data, error, setData, refresh } = useCachedResource<Profile[]>(
    `community:${kind}:${username}`,
    () =>
      (kind === "followers"
        ? community.followers(username, token)
        : community.following(username, token)
      ).then((r) => r.users),
  );
  const users = data ?? [];

  const patch = (p: Profile) =>
    setData((us) => (us ?? []).map((u) => (u.username === p.username ? p : u)));

  const title = kind === "followers" ? "Followers" : "Following";

  return (
    <PullToRefresh onRefresh={refresh}>
      <div className="panel">
        <button className="text-btn" onClick={onBack} style={{ marginBottom: 10 }}>
          ← Back
        </button>
        <div className="row">
          <strong>{title}</strong>
          <span className="hint mono" style={{ margin: 0 }}>
            @{username}
          </span>
        </div>
        {error && <p className="form-error">{error}</p>}
        {users.map((u) => (
          <div className="person-row" key={u.username}>
            <button className="post-author" onClick={() => onOpenUser(u.username)}>
              <Avatar name={u.display_name} size={36} url={u.avatar} />
              <span className="post-names">
                <span className="post-display">{u.display_name}</span>
                <span className="post-handle mono">@{u.username}</span>
              </span>
            </button>
            {!u.is_me && <FollowButton token={token} profile={u} onChanged={patch} />}
          </div>
        ))}
        {users.length === 0 && !error && (
          <p className="hint" style={{ margin: 0 }}>
            {kind === "followers"
              ? `${displayName} has no followers yet.`
              : `${displayName} isn't following anyone yet.`}
          </p>
        )}
      </div>
    </PullToRefresh>
  );
}

// Instruments offered in the profile editor, grouped by family so the dropdown
// stays scannable. Labels double as the stored value (the profile keeps a plain
// string), so a legacy free-text instrument still shows — see EditProfile.
const PROFILE_INSTRUMENTS: SelectOption[] = [
  { group: "Strings", value: "Violin", label: "Violin" },
  { group: "Strings", value: "Viola", label: "Viola" },
  { group: "Strings", value: "Cello", label: "Cello" },
  { group: "Strings", value: "Double bass", label: "Double bass" },
  { group: "Strings", value: "Harp", label: "Harp" },
  { group: "Strings", value: "Guitar", label: "Guitar" },
  { group: "Woodwinds", value: "Flute", label: "Flute" },
  { group: "Woodwinds", value: "Oboe", label: "Oboe" },
  { group: "Woodwinds", value: "Clarinet", label: "Clarinet" },
  { group: "Woodwinds", value: "Bassoon", label: "Bassoon" },
  { group: "Woodwinds", value: "Saxophone", label: "Saxophone" },
  { group: "Woodwinds", value: "Recorder", label: "Recorder" },
  { group: "Brass", value: "Trumpet", label: "Trumpet" },
  { group: "Brass", value: "French horn", label: "French horn" },
  { group: "Brass", value: "Trombone", label: "Trombone" },
  { group: "Brass", value: "Tuba", label: "Tuba" },
  { group: "Keyboard", value: "Piano", label: "Piano" },
  { group: "Keyboard", value: "Organ", label: "Organ" },
  { group: "Keyboard", value: "Harpsichord", label: "Harpsichord" },
  { group: "Percussion", value: "Percussion", label: "Percussion" },
  { group: "Percussion", value: "Drums", label: "Drums" },
  { group: "Voice", value: "Voice", label: "Voice" },
];

// The profile keeps `instrument` as a single string; multiple instruments are
// stored comma-separated. These convert to/from the list the editor works with.
const splitInstruments = (s: string): string[] =>
  s.split(",").map((x) => x.trim()).filter(Boolean);
const joinInstruments = (xs: string[]): string => xs.join(", ");

/** Live availability state for the username field as the user types. */
type UsernameAvail = { state: "idle" | "checking" | "ok" | "bad"; reason: string | null };

function EditProfile({
  token,
  profile,
  onSaved,
}: {
  token: string;
  profile: Profile;
  onSaved: (p: Profile) => void;
}) {
  const [username, setUsername] = useState(profile.username);
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [instruments, setInstruments] = useState(splitInstruments(profile.instrument));
  const [bio, setBio] = useState(profile.bio);
  const [avatar, setAvatar] = useState(profile.avatar);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avail, setAvail] = useState<UsernameAvail>({ state: "idle", reason: null });

  // The normalized handle we'd actually submit (the server lowercases + trims too).
  const handle = username.trim().toLowerCase();
  const usernameChanged = handle !== profile.username;

  // Debounced availability check whenever the handle differs from the current one.
  // The UNIQUE constraint is still the real arbiter on save — this just shows a
  // conflict (or an invalid handle) before the user submits.
  useEffect(() => {
    if (!usernameChanged) {
      setAvail({ state: "idle", reason: null });
      return;
    }
    setAvail({ state: "checking", reason: null });
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await community.checkUsername(handle, token);
        if (!cancelled) setAvail({ state: res.available ? "ok" : "bad", reason: res.reason });
      } catch (err) {
        if (!cancelled) setAvail({ state: "bad", reason: (err as Error).message });
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [handle, usernameChanged, token]);

  // The standard list, plus any legacy free-text instrument the profile already
  // had (kept as its own option so it stays selected until removed).
  const instrumentOptions: SelectOption[] = [
    ...instruments
      .filter((v) => !PROFILE_INSTRUMENTS.some((o) => o.value === v))
      .map((v) => ({ value: v, label: v })),
    ...PROFILE_INSTRUMENTS,
  ];

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Username is a separate endpoint; change it first, then editProfile returns
      // a profile that already reflects the new handle.
      if (usernameChanged) {
        await community.changeUsername(token, handle);
      }
      const updated = await community.editProfile(token, {
        display_name: displayName,
        instrument: joinInstruments(instruments),
        bio,
        avatar,
      });
      // If we sent a picture but it didn't come back, the practice server is too
      // old to store avatars — say so plainly instead of silently reverting to
      // the initials. (Keep the editor open so the message stays visible.)
      if (avatar && !updated.avatar) {
        setError(
          "Saved, but the profile picture didn't stick — your practice server may be out of date.",
        );
        return;
      }
      onSaved(updated);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Block save while a changed handle is still checking or known taken/invalid.
  const usernameBlocks = usernameChanged && avail.state !== "ok";

  return (
    <>
      <div className="auth-form" style={{ marginTop: 14 }}>
        <AvatarPicker
          name={displayName || profile.display_name}
          avatar={avatar}
          onChange={setAvatar}
          onError={setError}
        />
        <label>
          Username
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={20}
            aria-label="Username"
          />
        </label>
        {usernameChanged && avail.state === "checking" && (
          <p className="hint" style={{ margin: "-8px 0 0" }}>Checking @{handle}…</p>
        )}
        {usernameChanged && avail.state === "ok" && (
          <p className="hint" style={{ margin: "-8px 0 0" }}>✓ @{handle} is available</p>
        )}
        {usernameChanged && avail.state === "bad" && (
          <p className="form-error" style={{ margin: "-8px 0 0" }}>
            {avail.reason ?? "that username won't work"}
          </p>
        )}
        <label>
          Display name
          <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} />
        </label>
        <label>
          Instruments
          <MultiSelect
            values={instruments}
            onChange={setInstruments}
            options={instrumentOptions}
            placeholder="Select instruments…"
            aria-label="Instruments"
          />
        </label>
        <label>
          Bio
          <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={2} maxLength={240} />
        </label>
        {error && <p className="form-error">{error}</p>}
        <button className="primary" onClick={save} disabled={busy || usernameBlocks}>
          {busy ? "Saving…" : "Save profile"}
        </button>
      </div>
    </>
  );
}

/**
 * Profile-picture chooser: shows the current picture (or initials) and a menu
 * offering ways to set one — take a picture, pick from the photo library, or
 * (on the web) upload a file — plus a Remove option once a picture is set. The
 * chosen image goes through a circular cropper before it's applied.
 */
function AvatarPicker({
  name,
  avatar,
  onChange,
  onError,
}: {
  name: string;
  avatar: string;
  onChange: (dataUrl: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Raw image awaiting crop; non-null while the cropper is open.
  const [cropSrc, setCropSrc] = useState<string | null>(null);

  const choose = async (source: ImageSource) => {
    setOpen(false);
    setBusy(true);
    onError(null);
    try {
      const raw = await acquireImage(source);
      if (raw) setCropSrc(raw); // hand off to the cropper
    } catch (err) {
      onError((err as Error).message || "Couldn't open that source.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="avatar-picker">
      <Avatar name={name} size={72} url={avatar || undefined} />
      <div className="avatar-picker-actions">
        <button
          type="button"
          className="tonal"
          onClick={() => setOpen((o) => !o)}
          disabled={busy}
        >
          {busy ? "Loading…" : avatar ? "Change profile picture" : "Add profile picture"}
        </button>
        {open && (
          <div className="avatar-menu" role="menu">
            <button type="button" className="avatar-menu-item" onClick={() => choose("camera")}>
              Take a picture
            </button>
            <button type="button" className="avatar-menu-item" onClick={() => choose("photos")}>
              Choose from photos
            </button>
            <button type="button" className="avatar-menu-item" onClick={() => choose("file")}>
              Upload from file
            </button>
            {avatar && (
              <button
                type="button"
                className="avatar-menu-item avatar-menu-remove"
                onClick={() => {
                  setOpen(false);
                  onChange("");
                }}
              >
                Remove photo
              </button>
            )}
          </div>
        )}
      </div>
      {cropSrc && (
        <ImageCropper
          src={cropSrc}
          onCancel={() => setCropSrc(null)}
          onConfirm={(dataUrl) => {
            setCropSrc(null);
            onChange(dataUrl);
          }}
        />
      )}
    </div>
  );
}

/** "June 2026" from an ISO timestamp; falls back to the raw value if unparseable. */
function joinedLabel(createdAt: string): string {
  const d = new Date(createdAt);
  if (isNaN(d.getTime())) return createdAt;
  const month = d.toLocaleDateString(undefined, { month: "long" });
  const day = d.getDate();
  return `${month} ${day}${ordinalSuffix(day)}, ${d.getFullYear()}`;
}

/** "st"/"nd"/"rd"/"th" for a day-of-month (1→st, 2→nd, 11→th, 21→st). */
function ordinalSuffix(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return "th";
  switch (n % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

/** The earned-medal artwork (scalloped ring + tier core + glyph), shared by the
 *  profile's badge showcase and its favorites picker — mirrors quests/widgets Badge. */
function BadgeMedal({ glyph }: { glyph: AchievementDef["glyph"] }) {
  return (
    <span className="badge-medal" aria-hidden="true">
      <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
        <circle cx="32" cy="32" r="29" stroke="currentColor" strokeWidth="2.4" strokeDasharray="3.8 4.3" strokeLinecap="round" />
        <circle cx="32" cy="32" r="23" className="badge-core" />
      </svg>
      <span className="badge-glyph">
        <GlyphIcon glyph={glyph} />
      </span>
    </span>
  );
}

const MAX_FEATURED = 3; // a player features at most this many badges on their profile
const TIER_RANK: Record<Tier, number> = { gold: 0, silver: 1, bronze: 2 };

/** The default showcase when a player hasn't picked favorites yet: their most
 *  prestigious earned badges (gold → silver → bronze), so a visitor sees a tidy
 *  few rather than the whole wall. Stable within a tier (keeps ACHIEVEMENTS order). */
function topByTier(defs: AchievementDef[], n: number): AchievementDef[] {
  return [...defs].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]).slice(0, n);
}

/**
 * The badges shown on a profile. Rather than the player's whole cabinet, the
 * profile shows the (≤3) favorites they pinned — and the owner can pick them here.
 * Until any are pinned it auto-shows a tier-ranked default so the section is never
 * empty for someone with badges. The full cabinet still lives in the Quests view.
 */
function ProfileBadges({
  badges,
  featured,
  isMe,
  token,
  onChanged,
}: {
  badges: string[];
  featured: string[];
  isMe: boolean;
  token: string;
  onChanged: (p: Profile) => void;
}) {
  const owned = new Set(badges);
  const earned = ACHIEVEMENTS.filter((a) => owned.has(a.id));
  const byId = new Map(earned.map((a) => [a.id, a]));

  // The pinned favorites in the player's order, dropping any id no longer earned;
  // empty → fall back to the tier-ranked default so the showcase is never bare.
  const chosen = featured.map((id) => byId.get(id)).filter((a): a is AchievementDef => !!a);
  const display = chosen.length > 0 ? chosen : topByTier(earned, MAX_FEATURED);

  const [editing, setEditing] = useState(false);
  // The owner arranges favorites into MAX_FEATURED ordered slots; null = empty.
  // The slot order IS the on-profile order, so featured_badges = slots minus gaps.
  const [slots, setSlots] = useState<(string | null)[]>(() => Array(MAX_FEATURED).fill(null));
  // The slot a freshly-tapped badge drops into; tapping a slot retargets it.
  const [activeSlot, setActiveSlot] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEditing = () => {
    // Seed the slots from the pinned set, or the default showcase — so "Save" with
    // no change keeps exactly what was already on screen, in the same order.
    const seed = (chosen.length > 0 ? chosen : display).map((a) => a.id);
    const next: (string | null)[] = Array(MAX_FEATURED).fill(null);
    seed.slice(0, MAX_FEATURED).forEach((id, i) => (next[i] = id));
    setSlots(next);
    // Land on the first empty slot so the next tap fills a gap, not slot 1.
    const firstEmpty = next.indexOf(null);
    setActiveSlot(firstEmpty === -1 ? 0 : firstEmpty);
    setError(null);
    setEditing(true);
  };

  // Drop a badge into the active slot; if it already sits in another slot, move it
  // (a badge can't occupy two slots), then advance to the next still-empty slot.
  const place = (id: string) => {
    const next = slots.map((s) => (s === id ? null : s));
    next[activeSlot] = id;
    setSlots(next);
    const after = Array.from({ length: MAX_FEATURED }, (_, k) => (activeSlot + 1 + k) % MAX_FEATURED);
    const nextEmpty = after.find((k) => next[k] === null);
    if (nextEmpty !== undefined) setActiveSlot(nextEmpty);
  };

  const clearSlot = (i: number) => {
    setSlots((cur) => cur.map((s, k) => (k === i ? null : s)));
    setActiveSlot(i);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const featured = slots.filter((s): s is string => !!s);
      const updated = await community.editProfile(token, { featured_badges: featured });
      onChanged(updated);
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // The owner's picker: pick a slot, then tap an earned badge to drop it there.
  if (editing) {
    const filled = slots.filter(Boolean).length;
    return (
      <section className="profile-section">
        <div className="row">
          <strong>Arrange your {MAX_FEATURED} favorites</strong>
          <span className="hint" style={{ margin: 0 }}>
            {filled}/{MAX_FEATURED}
          </span>
        </div>

        {/* The slot tray: tap a slot to target it, ✕ to empty it. */}
        <ol className="badge-slots">
          {slots.map((id, i) => {
            const a = id ? byId.get(id) : undefined;
            const active = i === activeSlot;
            return (
              <li
                key={i}
                className={[
                  "badge-slot",
                  active ? "badge-slot-active" : "",
                  a ? `badge-${a.tier} badge-on` : "badge-slot-empty",
                ].join(" ")}
              >
                <button
                  type="button"
                  className="badge-slot-btn"
                  onClick={() => setActiveSlot(i)}
                  aria-pressed={active}
                  aria-label={
                    a
                      ? `Slot ${i + 1}: ${a.title}. Tap to choose a different badge.`
                      : `Slot ${i + 1}: empty. Tap, then pick a badge below.`
                  }
                >
                  {a ? <BadgeMedal glyph={a.glyph} /> : <span className="badge-slot-num">{i + 1}</span>}
                  <span className="badge-title">{a ? a.title : `Slot ${i + 1}`}</span>
                </button>
                {a && (
                  <button
                    type="button"
                    className="badge-slot-clear"
                    onClick={() => clearSlot(i)}
                    aria-label={`Empty slot ${i + 1}`}
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ol>

        <p className="hint" style={{ marginTop: 12, marginBottom: 0 }}>
          Tap a badge to put it in <strong>slot {activeSlot + 1}</strong>.
        </p>

        <ul className="badge-grid badge-pick-grid">
          {earned.map((a) => {
            const slotOf = slots.indexOf(a.id);
            // Box only the badge held by the active slot; a badge already taken by
            // another slot fades and locks (can't put the same badge in two slots).
            const inActive = slotOf === activeSlot;
            const inOther = slotOf !== -1 && slotOf !== activeSlot;
            return (
              <li
                key={a.id}
                className={["badge", `badge-${a.tier}`, "badge-on", inActive ? "badge-picked" : "", inOther ? "badge-dim" : ""].join(" ")}
              >
                <button
                  type="button"
                  className="badge-pick"
                  onClick={() => place(a.id)}
                  aria-pressed={inActive}
                  disabled={inOther}
                  aria-label={
                    inOther
                      ? `${a.title}, already in slot ${slotOf + 1}`
                      : inActive
                        ? `${a.title}, in slot ${activeSlot + 1}`
                        : `Put ${a.title} in slot ${activeSlot + 1}`
                  }
                >
                  <BadgeMedal glyph={a.glyph} />
                  <span className="badge-title">{a.title}</span>
                  {slotOf !== -1 && <span className="badge-slot-tag">Slot {slotOf + 1}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        {error && <p className="form-error">{error}</p>}
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button className="primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save favorites"}
          </button>
          <button className="tonal" onClick={() => setEditing(false)} disabled={busy}>
            Cancel
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="profile-section">
      <div className="row">
        <strong>Achievements</strong>
        {isMe && earned.length > 0 ? (
          <button className="text-btn" onClick={startEditing}>
            {chosen.length > 0 ? "Edit favorites" : "Choose favorites"}
          </button>
        ) : (
          earned.length > 0 && (
            <span className="hint" style={{ margin: 0 }}>
              {earned.length} earned
            </span>
          )
        )}
      </div>
      {display.length > 0 ? (
        // The blurb shows (we don't sync per-badge unlock dates) and medals only
        // ever wear the earned state — these are, by definition, unlocked.
        <ul
          className="badge-grid badge-showcase"
          // One column per pinned badge, so the row spans the card on a tablet
          // instead of auto-filling seven columns and hugging the left edge.
          style={{ "--showcase-cols": display.length } as CSSProperties}
        >
          {display.map((a) => (
            <li key={a.id} className={`badge badge-${a.tier} badge-on`}>
              <BadgeMedal glyph={a.glyph} />
              <span className="badge-title">{a.title}</span>
              <span className="badge-blurb">{a.blurb}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint" style={{ margin: 0 }}>
          {isMe ? "Practice to earn badges — they'll show here." : "No badges yet."}
        </p>
      )}
    </section>
  );
}

/** Rebuild the LibraryScore a repertoire entry references, so tapping it opens
 *  the same notation view as the Library tab. external_url isn't persisted in
 *  the repertoire, so external (PDF) pieces fall back to the library link-out. */
function repertoireToScore(item: RepertoireItem): LibraryScore {
  return {
    uid: `${item.source}:${item.ext_id}`,
    source: item.source,
    ext_id: item.ext_id,
    title: item.title,
    composer: item.composer,
    instrument: item.instrument,
    kind: item.kind === "external" ? "external" : item.kind === "pdf" ? "pdf" : "musicxml",
    musicxml_url: item.musicxml_url,
  };
}

/** A player's saved repertoire. Tapping a piece opens its sheet music; the owner
 *  can remove entries. */
function ProfileRepertoire({
  items,
  isMe,
  token,
  onRemoved,
  onOpen,
}: {
  items: RepertoireItem[];
  isMe: boolean;
  token: string;
  onRemoved: (id: number) => void;
  onOpen: (item: RepertoireItem) => void;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);

  const remove = async (id: number) => {
    setBusyId(id);
    try {
      await community.removeRepertoire(token, id);
      onRemoved(id);
    } catch {
      /* leave it in place; a refresh will reconcile */
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="profile-section">
      <strong>Repertoire</strong>
      {items.length > 0 ? (
        <ul className="repertoire-list">
          {items.map((item) => (
            <li key={item.id} className="repertoire-row">
              <button
                className="repertoire-text"
                onClick={() => onOpen(item)}
                aria-label={`Open sheet music for ${item.title}`}
              >
                <span className="repertoire-title">{item.title}</span>
                {(item.composer || item.instrument) && (
                  <span className="repertoire-sub">
                    {[item.composer, item.instrument].filter(Boolean).join(" · ")}
                  </span>
                )}
              </button>
              {isMe && (
                <button
                  className="zoom-btn"
                  aria-label={`Remove ${item.title}`}
                  disabled={busyId === item.id}
                  onClick={() => remove(item.id)}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint" style={{ margin: "6px 0 0" }}>
          No pieces saved yet.
        </p>
      )}
    </section>
  );
}
