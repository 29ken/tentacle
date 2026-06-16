import { useEffect, useState, type FormEvent } from "react";
import {
  community,
  type Post,
  type PostComment,
  type Profile,
  type RepertoireItem,
} from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { DEFAULT_TTL, isFresh, readCache, useCachedResource, writeCache } from "../state/resourceCache.ts";
import { useHistory } from "../state/useHistory.ts";
import { ACHIEVEMENTS } from "../state/achievements.ts";
import { levelFromXp } from "../state/quests.ts";
import { GlyphIcon } from "../quests/widgets.tsx";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { CommentIcon, HeartIcon } from "../ui/icons.tsx";
import { pickProfileImage, type ImageSource } from "../ui/pickImage.ts";
import { runLabel, runToAttachment, scoreBand } from "./share.ts";
import { timeAgo } from "./timeago.ts";

/**
 * Community: follow other players and share practice results into a feed —
 * profiles, follows, likes, comments. Signed out, it shows a join/sign-in
 * panel plus the public "new on Tentacle" stream so there's something to see.
 */
export function CommunityView({
  initialTab = "feed",
}: {
  /** Opening tab — "profile" when arriving from the Account header. */
  initialTab?: "feed" | "people" | "profile";
} = {}) {
  const { token, user, signIn, setUser, signOut } = useCommunityAuth();
  const [tab, setTab] = useState<"feed" | "people" | "profile">(initialTab);
  // Drill-in profile (tapping an author/handle anywhere). null = the tab view.
  const [viewing, setViewing] = useState<string | null>(null);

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
        setUser(p);
      })
      .catch((e: Error) => {
        if (/sign in/i.test(e.message)) signOut();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (!token || !user) return <AuthPanel onSignedIn={signIn} />;

  const openUser = (username: string) => setViewing(username);

  if (viewing) {
    return (
      <ProfileView
        username={viewing}
        token={token}
        me={user}
        onBack={() => setViewing(null)}
        onOpenUser={openUser}
        onMeChanged={setUser}
        onSignOut={signOut}
      />
    );
  }

  return (
    <>
      <div className="segmented community-tabs" role="tablist">
        {(
          [
            ["feed", "Feed"],
            ["people", "Players"],
            ["profile", "Profile"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={["segment", tab === id ? "segment-active" : ""].join(" ")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "feed" && <FeedView token={token} onOpenUser={openUser} />}
      {tab === "people" && <PeopleView token={token} onOpenUser={openUser} />}
      {tab === "profile" && (
        <ProfileView
          username={user.username}
          token={token}
          me={user}
          onOpenUser={openUser}
          onMeChanged={setUser}
          onSignOut={signOut}
        />
      )}
    </>
  );
}

/** Profile picture when one is set, else an initial-letter tonal circle. */
function Avatar({ name, size = 40, url }: { name: string; size?: number; url?: string }) {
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

function AuthPanel({ onSignedIn }: { onSignedIn: (token: string, user: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "join">("join");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Post[] | null>(null);

  // A taste of the feed while signed out, like Instagram's logged-out pages.
  useEffect(() => {
    community
      .recentPosts(null)
      .then((r) => setPreview(r.posts.slice(0, 5)))
      .catch(() => setPreview(null));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === "join"
          ? await community.register(username.trim(), password, displayName.trim() || undefined)
          : await community.login(username.trim(), password);
      onSignedIn(res.token, res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>{mode === "join" ? "Join the community" : "Welcome back"}</strong>
        </div>
        <p className="hint">
          Follow other players, share what you're practicing, and cheer each other on. Your
          practice history stays on this device unless you share a run.
        </p>
        <div className="segmented" style={{ marginBottom: 14 }}>
          <button
            className={["segment", mode === "join" ? "segment-active" : ""].join(" ")}
            onClick={() => setMode("join")}
          >
            Create account
          </button>
          <button
            className={["segment", mode === "login" ? "segment-active" : ""].join(" ")}
            onClick={() => setMode("login")}
          >
            Sign in
          </button>
        </div>
        <form className="auth-form" onSubmit={submit}>
          <label>
            Username
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. anna.violin"
              autoCapitalize="none"
              autoCorrect="off"
              required
            />
          </label>
          {mode === "join" && (
            <label>
              Display name <span className="hint-inline">(optional)</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Anna K"
                maxLength={40}
              />
            </label>
          )}
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={6}
              required
            />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="primary" disabled={busy || !username || password.length < 6}>
            {busy ? "One moment…" : mode === "join" ? "Create account" : "Sign in"}
          </button>
        </form>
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
      <Composer token={token} onPosted={refresh} />
      {error && (
        <div className="panel">
          <p className="form-error">{error}</p>
        </div>
      )}
      {loading && (
        <div className="panel">
          <p className="hint" style={{ margin: 0 }}>
            <span className="spinner" /> Loading your feed…
          </p>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recent = runs.slice(0, 12);
  const chosen = recent.find((r) => r.id === runId) ?? null;

  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      await community.createPost(token, caption, chosen ? runToAttachment(chosen) : null);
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
          {post.grades && (
            <span className="hint" style={{ margin: 0 }}>
              {post.grades.green}g/{post.grades.yellow}y/{post.grades.red}r
            </span>
          )}
          {post.score != null && (
            <span className={`chip grade-${scoreBand(post.score)} post-score`}>
              {Math.round(post.score)}
            </span>
          )}
        </div>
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
  const toggle = async () => {
    setBusy(true);
    try {
      const updated = profile.is_following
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
    <button className={profile.is_following ? "tonal" : "primary"} onClick={toggle} disabled={busy}>
      {profile.is_following ? "Following" : "Follow"}
    </button>
  );
}

// --- Profile -----------------------------------------------------------------------

function ProfileView({
  username,
  token,
  me,
  onBack,
  onOpenUser,
  onMeChanged,
  onSignOut,
}: {
  username: string;
  token: string;
  me: Profile;
  /** Present when drilled in from elsewhere (shows a back row). */
  onBack?: () => void;
  onOpenUser: (username: string) => void;
  onMeChanged: (p: Profile) => void;
  onSignOut: () => void;
}) {
  const [editing, setEditing] = useState(false);
  // The profile shows only the 3 newest posts until "See more" expands the list.
  const [showAllPosts, setShowAllPosts] = useState(false);

  // Profile + that player's posts, cached together and keyed by handle so drilling
  // between players (and reopening your own Profile tab) doesn't refetch every time.
  const { data, error, refresh, setData } = useCachedResource<{
    profile: Profile;
    posts: Post[];
    repertoire: RepertoireItem[];
  }>(`community:profile:${username}`, async () => {
    const profile = await community.getProfile(username, token);
    const posts = await community.userPosts(username, token).then((r) => r.posts, () => []);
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

  const signOutEverywhere = async () => {
    try {
      await community.logout(token);
    } catch {
      /* the local session goes regardless */
    }
    onSignOut();
  };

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
              <span className="grade-tag grade-green profile-instrument">
                {profile.instrument}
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
          <span>
            <strong>{profile.posts}</strong> posts
          </span>
          <span>
            <strong>{profile.followers}</strong> followers
          </span>
          <span>
            <strong>{profile.following}</strong> following
          </span>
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
        {profile.is_me && me.username === username && (
          <div className="row" style={{ justifyContent: "flex-end", marginTop: 8 }}>
            <button className="text-btn" onClick={signOutEverywhere}>
              Sign out
            </button>
          </div>
        )}

        <ProfileBadges badges={profile.badges ?? []} isMe={profile.is_me} />

        <ProfileRepertoire
          items={repertoire}
          isMe={profile.is_me}
          token={token}
          onRemoved={dropRepertoire}
        />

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
      </div>
    </PullToRefresh>
  );
}

function EditProfile({
  token,
  profile,
  onSaved,
}: {
  token: string;
  profile: Profile;
  onSaved: (p: Profile) => void;
}) {
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [instrument, setInstrument] = useState(profile.instrument);
  const [bio, setBio] = useState(profile.bio);
  const [avatar, setAvatar] = useState(profile.avatar);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await community.editProfile(token, {
        display_name: displayName,
        instrument,
        bio,
        avatar,
      });
      onSaved(updated);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-form" style={{ marginTop: 14 }}>
      <AvatarPicker
        name={displayName || profile.display_name}
        avatar={avatar}
        onChange={setAvatar}
        onError={setError}
      />
      <label>
        Display name
        <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} />
      </label>
      <label>
        Instrument
        <input
          type="text"
          value={instrument}
          onChange={(e) => setInstrument(e.target.value)}
          placeholder="violin, viola, cello…"
          maxLength={40}
        />
      </label>
      <label>
        Bio
        <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={2} maxLength={240} />
      </label>
      {error && <p className="form-error">{error}</p>}
      <button className="primary" onClick={save} disabled={busy}>
        {busy ? "Saving…" : "Save profile"}
      </button>
    </div>
  );
}

/**
 * Profile-picture chooser: shows the current picture (or initials) and a menu
 * offering the three ways to set one — take a picture, pick from the photo
 * library, or upload a file — plus a Remove option once a picture is set.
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

  const choose = async (source: ImageSource) => {
    setOpen(false);
    setBusy(true);
    onError(null);
    try {
      const picked = await pickProfileImage(source);
      if (picked) onChange(picked);
    } catch (err) {
      onError((err as Error).message || "Couldn't load that image.");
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
          {busy ? "Loading…" : avatar ? "Change photo" : "Add photo"}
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
    </div>
  );
}

/** "June 2026" from an ISO timestamp; falls back to the raw value if unparseable. */
function joinedLabel(createdAt: string): string {
  const d = new Date(createdAt);
  return isNaN(d.getTime())
    ? createdAt
    : d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** The player's unlocked achievement badges, mirrored from their device. Badge
 *  ids map to the static ACHIEVEMENTS defs (titles/glyphs live client-side). */
function ProfileBadges({ badges, isMe }: { badges: string[]; isMe: boolean }) {
  const owned = new Set(badges);
  const earned = ACHIEVEMENTS.filter((a) => owned.has(a.id));
  return (
    <section className="profile-section">
      <div className="row">
        <strong>Achievements</strong>
        <span className="hint" style={{ margin: 0 }}>
          {earned.length}/{ACHIEVEMENTS.length}
        </span>
      </div>
      {earned.length > 0 ? (
        // The medal markup mirrors quests/widgets Badge, but shows the blurb (we
        // don't sync per-badge unlock dates) and only ever the earned state.
        <ul className="badge-grid">
          {earned.map((a) => (
            <li key={a.id} className="badge badge-on">
              <span className="badge-medal" aria-hidden="true">
                <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
                  <circle cx="32" cy="32" r="29" stroke="currentColor" strokeWidth="2.4" strokeDasharray="3.8 4.3" strokeLinecap="round" />
                  <circle cx="32" cy="32" r="23" className="badge-core" />
                </svg>
                <span className="badge-glyph">
                  <GlyphIcon glyph={a.glyph} />
                </span>
              </span>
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

/** A player's saved repertoire; the owner can remove entries. */
function ProfileRepertoire({
  items,
  isMe,
  token,
  onRemoved,
}: {
  items: RepertoireItem[];
  isMe: boolean;
  token: string;
  onRemoved: (id: number) => void;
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
              <span className="repertoire-text">
                <span className="repertoire-title">{item.title}</span>
                {(item.composer || item.instrument) && (
                  <span className="repertoire-sub">
                    {[item.composer, item.instrument].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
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
          {isMe
            ? "Save pieces from the Library (“Add to repertoire”) to build your list."
            : "No pieces saved yet."}
        </p>
      )}
    </section>
  );
}
