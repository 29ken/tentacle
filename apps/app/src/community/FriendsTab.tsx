/**
 * Friends — the people you practise alongside, and how their week is going.
 *
 * One board, up to three scopes:
 *   · Class    — your classmates, ranked by this week's practice. Reads the
 *                class's own board, which its teacher can switch off.
 *   · Friends  — the players you follow (and you).
 *   · Everyone — every consented account on the server.
 *
 * One search bar, between the scope chips and the rows, does two things with
 * the same words. It filters the board — matching rows stay, each with the rank
 * it holds on the whole board, so "where's Ben among fifty" is a keystroke. And
 * for whoever it doesn't find there, it's the lookup: players the board doesn't
 * list come back from the server under "Not on this board", with a Follow
 * button — which is how a friend gets added, since by definition they aren't on
 * your Friends board yet. A lookup, not a directory: the server lists nobody for
 * an empty query, so the way to find someone is to be given their handle.
 *
 * A school-consented under-13 (consent_status "pending") can neither follow
 * nor be listed publicly (the server's classroom_user admits them to classwork
 * and nothing social), so for them the tab is the class board alone and the
 * bar only filters it.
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
import { filterBoard, normalizeTerm, notOnBoard } from "./boardFilter.ts";

type Scope = "class" | "friends" | "global";

interface Board {
  entries: LeaderboardEntry[];
  /** False when a class's teacher has switched its board off. */
  enabled: boolean;
}

/** Characters before the lookup asks the server — a one-letter query matches
 *  half of it. The board filter itself starts at the first keystroke. */
const LOOKUP_MIN = 2;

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

  // The one search bar. The board filters on every keystroke (it's in hand); the
  // server lookup waits for typing to settle and for enough letters to be worth it.
  const [q, setQ] = useState("");
  const term = normalizeTerm(q);
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(term), 250);
    return () => window.clearTimeout(t);
  }, [term]);
  const lookupOn = socialOk && settled.length >= LOOKUP_MIN;
  const lookup = useCachedResource<Profile[]>(
    `community:people:${settled}`,
    () => community.searchUsers(settled, token).then((r) => r.users),
    { enabled: lookupOn },
  );
  const patchFound = (p: Profile) =>
    lookup.setData((us) => (us ?? []).map((u) => (u.username === p.username ? p : u)));

  const rows = filterBoard(entries, term);
  // Only once the lookup has answered for what's typed now — stale results for a
  // shorter query would flash the wrong people under the board.
  const found = lookupOn && settled === term ? notOnBoard(lookup.data ?? [], entries) : [];
  const lookupSettled = lookupOn && settled === term && lookup.data !== undefined;

  // `enabled` only gates the mount fetch — refresh() would still hit the network,
  // so a pull must skip the live half too while studios are deferred.
  const refresh = () =>
    Promise.all([
      LIVE_STUDIOS_ENABLED ? live.refresh() : Promise.resolve(),
      scope !== null ? board.refresh() : Promise.resolve(),
      classes.refresh(),
    ]);

  // What an empty board says depends on why it's empty.
  const empty = boardOff
    ? "Your teacher has turned the class board off."
    : term
      ? lookupOn
        ? lookupSettled && found.length === 0
          ? `No player named “${q.trim()}”.`
          : null // the lookup's rows (or its spinner-less wait) speak instead
        : `No one named “${q.trim()}” on this board.`
      : scope === "class"
        ? "No one in the class has practised this week yet — be the first!"
        : scope === "friends"
          ? "No one you follow has practised this week yet. Find a player above to add them."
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
        {scope !== null && (
          <input
            type="search"
            className="people-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={socialOk ? "Find a player by name or @handle" : "Find a classmate"}
            aria-label={socialOk ? "Find a player by name or @handle" : "Find a classmate"}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            style={{ marginTop: 8 }}
          />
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
          rows.map(({ entry: e, rank }) => (
            <button
              key={e.username}
              className={["leaderboard-row", e.is_me ? "is-me" : ""].join(" ")}
              onClick={() => onOpenUser(e.username)}
            >
              <span className="leaderboard-rank">{rank}</span>
              <Avatar name={e.display_name} size={36} url={e.avatar} />
              <span className="post-names">
                <span className="post-display">{e.display_name}</span>
                <span className="post-handle mono">@{e.username}</span>
              </span>
              <span className="leaderboard-mins">{formatPractisedTime(e.minutes)}</span>
            </button>
          ))}
        {scope !== null && !board.error && board.data && rows.length === 0 && empty && (
          <p className="hint" style={{ margin: 0 }}>
            {empty}
          </p>
        )}

        {/* The lookup's half: players the board doesn't list, each with the
            follow button — where a friend actually gets added. */}
        {lookupOn && lookup.error && <p className="form-error">{lookup.error}</p>}
        {found.length > 0 && (
          <>
            <p className="hint" style={{ margin: "12px 0 4px" }}>
              Not on this board
            </p>
            {found.map((u) => (
              <div className="person-row" key={u.username}>
                <button className="post-author" onClick={() => onOpenUser(u.username)}>
                  <Avatar name={u.display_name} size={36} url={u.avatar} />
                  <span className="post-names">
                    <span className="post-display">{u.display_name}</span>
                    <span className="post-handle mono">@{u.username}</span>
                  </span>
                </button>
                <FollowButton token={token} profile={u} onChanged={patchFound} />
              </div>
            ))}
          </>
        )}
      </div>
    </PullToRefresh>
  );
}
