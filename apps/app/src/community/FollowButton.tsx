/** The follow button and its four-state label — shared by profiles, follower
 *  lists and the Friends tab's lookup rows. */
import { useState } from "react";
import { community, type Profile } from "../api/community.ts";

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
export function followLabel(isFollowing: boolean, followsYou: boolean): string {
  if (isFollowing) return followsYou ? "Friends" : "Following";
  return followsYou ? "Follow back" : "Follow";
}

export function FollowButton({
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
