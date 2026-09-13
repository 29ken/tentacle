/**
 * Live studios — the "Live now" rooms to drop into, and a visitor's view of one.
 *
 * Public/friends studios are deferred while we watch what the backend costs:
 * browsing live rooms polls /studios/live every 15s per viewer, on top of the
 * owner-side heartbeat behind it, and nothing else in Community depends on it.
 * Flip LIVE_STUDIOS_ENABLED to `true` to bring "Live now" back above the Friends
 * board — the room UI, the API client and the server routes are all still here,
 * untouched. (The Karaoke door has the matching SOCIAL_STUDIOS_ENABLED flag.)
 */
import { useEffect, useState } from "react";
import { community, type LiveStudio, type StudioRoomState } from "../api/community.ts";
import { type CachedResource, useCachedResource } from "../state/resourceCache.ts";
import { StudioRoom } from "../studio/StudioRoom.tsx";
import { Avatar } from "./Avatar.tsx";
import { UserText } from "./UserText.tsx";

export const LIVE_STUDIOS_ENABLED = false;

/** The live-rooms list, fetched only while studios are enabled. `enabled` gates
 *  the mount fetch alone — a caller's pull-to-refresh must also skip
 *  `refresh()` while the flag is off, or the pull would hit the network. */
export function useLiveStudios(token: string): CachedResource<LiveStudio[]> {
  return useCachedResource<LiveStudio[]>(
    "community:studios:live",
    () => community.liveStudios(token).then((r) => r.studios),
    { ttl: 15_000, enabled: LIVE_STUDIOS_ENABLED },
  );
}

/** "Live now" — who is practising with the door open. */
export function LiveStudiosPanel({
  studios,
  error,
  onOpenStudio,
}: {
  studios: LiveStudio[];
  error: string | null;
  onOpenStudio: (username: string) => void;
}) {
  return (
    <div className="panel">
      <div className="row">
        <strong>Live now</strong>
      </div>
      {error && (
        <p className="hint" style={{ margin: 0 }}>
          Live studios aren't available yet — check back soon.
        </p>
      )}
      {!error && studios.length === 0 && (
        <p className="hint" style={{ margin: 0 }}>
          No one's practising live right now. Open yours from the Studio tab!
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
              <UserText>{s.owner.display_name}</UserText>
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
  );
}

/** A visitor's view of a live studio: join on open, poll the room every few
 *  seconds, comment, and leave when you back out. */
export function StudioRoomView({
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
