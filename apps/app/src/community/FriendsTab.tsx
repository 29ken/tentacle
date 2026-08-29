/**
 * Friends — the people you practise alongside, and how their week is going.
 *
 * One board, up to three scopes:
 *   · Class    — your classmates, ranked by this week's practice. Reads the
 *                class's own board, which its teacher can switch off.
 *   · Friends  — the players you follow (and you).
 *   · Everyone — every consented account on the server.
 *
 * Under it, "Add a friend": a lookup by @handle, not a directory. The server
 * lists nobody for an empty query, so the only way to find a player is to be
 * given their handle — deliberate for an app whose users include children.
 *
 * A school-consented under-13 (consent_status "pending") can neither follow
 * nor be listed publicly (the server's classroom_user admits them to classwork
 * and nothing social), so for them the tab is the class board alone.
 */
import { useEffect, useState } from "react";
import {
  community,
  type ClassroomSummary,
  type LeaderboardEntry,
  type Profile,
} from "../api/community.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { formatPractisedTime, weekDayKeys } from "../state/studioTime.ts";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { CLASSES_KEY } from "../classroom/shared.tsx";
import { Avatar } from "./Avatar.tsx";
import { FollowButton } from "./FollowButton.tsx";
import { LIVE_STUDIOS_ENABLED, LiveStudiosPanel, useLiveStudios } from "./LiveStudios.tsx";

type Scope = "class" | "friends" | "global";

interface Board {
  entries: LeaderboardEntry[];
  /** False when a class's teacher has switched its board off. */
  enabled: boolean;
}

export function FriendsTab({
  token,
  me,
  onOpenUser,
  onOpenStudio,
}: {
  token: string;
  me: Profile;
  onOpenUser: (username: string) => void;
  onOpenStudio: (username: string) => void;
}) {
  // The classes you're in, from the same durable cache the Classes tab keeps, so
  // arriving here costs no extra request when it was refreshed recently.
  const classes = useCachedResource<ClassroomSummary[]>(
    CLASSES_KEY,
    () => community.myClassrooms(token).then((r) => r.classrooms),
    { ttl: 20_000, persist: true },
  );
  const myClasses = (classes.data ?? []).filter((c) => c.status !== "pending");
  // An older server omits consent_status → treated as granted.
  const socialOk = me.consent_status !== "pending";

  const scopes: [Scope, string][] = [];
  if (myClasses.length > 0) scopes.push(["class", "Class"]);
  if (socialOk) scopes.push(["friends", "Friends"], ["global", "Everyone"]);
  const available = scopes.map(([id]) => id);

  // What the player picked, if it's still on offer; else the first scope there
  // is — Class when they're in one, since that's the board that means something.
  const [picked, setPicked] = useState<Scope | null>(null);
  const scope: Scope | null =
    available.length === 0 ? null : picked && available.includes(picked) ? picked : available[0];
  const [classId, setClassId] = useState<number | null>(null);
  const cls = myClasses.find((c) => c.id === classId) ?? myClasses[0];

  const live = useLiveStudios(token);

  // The board covers the calendar week, so it's the viewer's own local Monday that
  // bounds it — the same first day the home screen's "This week" counts from. It's
  // part of the cache key too, so Monday starts a fresh board instead of showing
  // last week's cached total until the TTL lapses.
  const weekStart = weekDayKeys()[0];
  const boardKey =
    scope === "class" && cls
      ? `community:class:${cls.id}:board:${weekStart}`
      : `community:leaderboard:${scope ?? "none"}:${weekStart}`;
  const board = useCachedResource<Board>(
    boardKey,
    async () => {
      if (scope === "class" && cls) {
        const r = await community.classLeaderboard(token, cls.id, weekStart);
        return { entries: r.entries, enabled: r.enabled };
      }
      const r = await community.leaderboard(
        token,
        scope === "friends" ? "friends" : "global",
        "week",
        weekStart,
      );
      return { entries: r.entries, enabled: true };
    },
    { enabled: scope !== null },
  );
  const entries = board.data?.entries ?? [];
  const boardOff = board.data?.enabled === false;

  // `enabled` only gates the mount fetch — refresh() would still hit the network,
  // so a pull must skip the live half too while studios are deferred.
  const refresh = () =>
    Promise.all([
      LIVE_STUDIOS_ENABLED ? live.refresh() : Promise.resolve(),
      scope !== null ? board.refresh() : Promise.resolve(),
      classes.refresh(),
    ]);

  const empty = boardOff
    ? "Your teacher has turned the class board off."
    : scope === "class"
      ? "No one in the class has practised this week yet — be the first!"
      : scope === "friends"
        ? "No one you follow has practised this week yet. Add a friend below to see their week here."
        : "No practice logged this week yet — be the first!";

  return (
    <PullToRefresh onRefresh={refresh}>
      {LIVE_STUDIOS_ENABLED && (
        <LiveStudiosPanel
          studios={live.data ?? []}
          error={live.error}
          onOpenStudio={onOpenStudio}
        />
      )}

      <div className="panel">
        {scopes.length > 1 && (
          <div className="segmented" role="tablist">
            {scopes.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={scope === id}
                className={["segment", scope === id ? "segment-active" : ""].join(" ")}
                onClick={() => setPicked(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {scope === "class" && cls && myClasses.length > 1 && (
          <select
            aria-label="Which class"
            value={cls.id}
            onChange={(e) => setClassId(Number(e.target.value))}
            style={{ marginTop: 8 }}
          >
            {myClasses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <p className="hint leaderboard-caption">
          {scope === "class" && cls
            ? `${cls.name} · practice time this week (resets Monday)`
            : "Practice time · this week (resets Monday)"}
        </p>
        {scope === null && (
          <p className="hint" style={{ margin: 0 }}>
            {socialOk
              ? "Nothing to rank yet."
              : "Join your teacher's class to see how your classmates' week is going."}
          </p>
        )}
        {scope !== null && board.error && (
          <p className="hint" style={{ margin: 0 }}>
            The board isn't available yet — check back soon.
          </p>
        )}
        {scope !== null &&
          !board.error &&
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
        {scope !== null && !board.error && board.data && entries.length === 0 && (
          <p className="hint" style={{ margin: 0 }}>
            {empty}
          </p>
        )}
      </div>

      {socialOk && <AddFriend token={token} onOpenUser={onOpenUser} />}
    </PullToRefresh>
  );
}

/** Find a player by the handle they gave you, and follow them from the result. */
function AddFriend({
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

  // Two characters before asking: a one-letter query matches half the server.
  const term = dq.trim().replace(/^@/, "");
  const ready = term.length >= 2;
  const { data, error, setData } = useCachedResource<Profile[]>(
    `community:people:${term}`,
    () => community.searchUsers(term, token).then((r) => r.users),
    { enabled: ready },
  );
  const users = ready ? (data ?? []) : [];

  const patch = (p: Profile) =>
    setData((us) => (us ?? []).map((u) => (u.username === p.username ? p : u)));

  return (
    <div className="panel">
      <div className="row">
        <strong>Add a friend</strong>
      </div>
      <input
        type="search"
        className="people-search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Their @handle"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <p className="hint" style={{ margin: "6px 0 0" }}>
        Ask them for their handle — it's the @name under theirs on their profile.
      </p>
      {ready && error && <p className="form-error">{error}</p>}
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
      {ready && data && users.length === 0 && !error && (
        <p className="hint" style={{ margin: "8px 0 0" }}>
          No player named @{term}.
        </p>
      )}
    </div>
  );
}
