import { useEffect, useState } from "react";
import { community, type Post } from "../api/community.ts";
import {
  MAX_AUTH_STRIKES,
  clearAuthStrikes,
  noteAuthStrike,
  useCommunityAuth,
} from "../state/useCommunityAuth.ts";
import { ClassroomsTab, ClassroomScreen } from "../classroom/ClassroomsView.tsx";
import { DEFAULT_TTL, isFresh, readCache, writeCache } from "../state/resourceCache.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { useFeedEnabled } from "../state/useFeedEnabled.ts";
import type { NotificationTarget } from "../notifications/render.ts";
import { isSessionRejected } from "./apiFailure.ts";
import { isForCurrentSession, notificationTargetAction } from "./sessionRace.ts";
import { FeedView, PostCard } from "./FeedView.tsx";
import { FriendsTab } from "./FriendsTab.tsx";
import { type FollowList, ProfileView } from "./ProfileView.tsx";
import { StudioRoomView } from "./LiveStudios.tsx";

// The face drawn on every Community surface; also imported from here by the
// Account header and the notifications inbox.
export { Avatar } from "./Avatar.tsx";

/** The sub-tabs, plus "profile" for your own profile opened from the Account
 *  header (which shows no bar, since nothing in it would be selected). */
export type CommunityTab = "classes" | "friends" | "feed" | "profile";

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
 * Community: the people you practise with.
 *
 * Classes lead — a teacher's class is the one social loop this app is built
 * around (assignments out, verified homework back), and it's where a student
 * arrives with a purpose. Friends is the players you follow and how their week
 * is going. The open feed (posts, likes, comments) is deferred behind a server
 * flag and shows only for allowlisted accounts. Signed out, the tab is a
 * sign-in panel: there is nothing here that isn't about an account.
 */
export function CommunityView({
  initialTab = "classes",
  openTarget = null,
  onTargetOpened,
  onSignIn,
  onPlayScore,
  onOpenScales,
}: {
  /** Opening tab — "profile" when arriving from the Account header. */
  initialTab?: CommunityTab;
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
  const [tab, setTab] = useState<CommunityTab>(initialTab);
  // The feed is deferred (see state/useFeedEnabled.ts): hide its tab unless the
  // server allows this account, and land on Classes wherever Feed would have shown.
  const feedOn = useFeedEnabled((s) => s.enabled);
  const shownTab: CommunityTab = tab === "feed" && !feedOn ? "classes" : tab;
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
  // Dropped means consumed too: left in place, the target fired for the first
  // token to appear, i.e. whichever account signed in next on a shared iPad.
  useEffect(() => {
    const action = notificationTargetAction(openTarget, token);
    if (action === "none") return;
    if (action === "open" && openTarget) {
      if (openTarget.kind === "user") setViewing([{ user: openTarget.username, list: null }]);
      else if (openTarget.kind === "class") {
        setTab("classes");
        setViewingClass(openTarget.classId);
      } else if (openTarget.kind === "post") setTab("feed");
    }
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
    // Applied only while THIS token is still the one signed in. The request has
    // no epoch, so on a shared device with a hung network it can resolve after
    // this account signed out and another signed in — and setUser would then
    // read the old profile as a rename of the new account, moving every scoped
    // store under the wrong name. See sessionRace.ts.
    const stillMine = () => isForCurrentSession(token, useCommunityAuth.getState().token);
    community
      .me(token)
      .then((p) => {
        if (!stillMine()) return;
        writeCache(key, true); // stamp the validation time (the profile lives in the auth store)
        clearAuthStrikes(); // a good response clears any prior strike
        setUser(p);
      })
      .catch((e: unknown) => {
        if (!stillMine()) return; // a dead token's rejection is not a strike against the next
        // A network/unreachable error is inconclusive — never sign out on it, and
        // it carries no status, so isSessionRejected leaves it alone. A single
        // auth rejection is no longer enough either: a lone 401 from a server
        // cold-start (or a momentarily-wrong replica on a scaled backend) must not
        // discard a still-valid login. Sign out only once the server has rejected
        // the token on several consecutive re-validations (see noteAuthStrike).
        if (isSessionRejected(e) && noteAuthStrike() >= MAX_AUTH_STRIKES) signOut();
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
        <div className="segmented community-tabs" role="group" aria-label="Community section">
          {(
            [
              ["classes", "Classes"],
              ["friends", "Friends"],
              ["feed", "Feed"],
            ] as const
          )
            .filter(([id]) => id !== "feed" || feedOn)
            .map(([id, label]) => (
              <button
                key={id}
                aria-pressed={shownTab === id}
                className={["segment", shownTab === id ? "segment-active" : ""].join(" ")}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
        </div>
      )}

      {shownTab === "classes" && <ClassroomsTab token={token} onOpen={setViewingClass} />}
      {shownTab === "friends" && (
        <FriendsTab token={token} me={user} onOpenUser={openUser} onOpenStudio={openStudio} />
      )}
      {shownTab === "feed" && <FeedView token={token} onOpenUser={openUser} />}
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

// --- Auth ---------------------------------------------------------------------

/**
 * Signed-out Community: a short invite plus a "Sign in" button that opens the
 * Welcome screen — the app's single join/login surface. (We no longer duplicate
 * the account form here.) Below it, a taste of the public feed so there's
 * something to see, like Instagram's logged-out pages — only while the feed is on.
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
          {/* Two whole strings, not a shared tail: the translator matches a text
              node as a whole, and what it says has to be true — signing in backs
              the practice history up to the account and puts practice time on the
              class and friends boards, which the old line denied. */}
          {feedOn
            ? "Join your teacher's class, follow other players, and share what you're practicing. Signing in backs up your practice history to your account and shows your practice time to your class and friends."
            : "Join your teacher's class, add friends by @handle, and see how everyone's practice week is going. Signing in backs up your practice history to your account and shows your practice time to your class and friends."}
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
