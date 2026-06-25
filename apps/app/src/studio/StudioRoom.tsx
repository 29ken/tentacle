import { useState } from "react";
import type { StudioRoomState } from "../api/community.ts";
import { timeAgo } from "../community/timeago.ts";

function MiniAvatar({ name, url, size = 32 }: { name: string; url?: string; size?: number }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.44 }}>
      {url ? <img src={url} alt="" className="avatar-img" /> : letter}
    </span>
  );
}

/**
 * The inside of a studio room: who's here (with what the owner is practising), a
 * live comment wall, and a composer. Shared by the owner's StudioView and a
 * visitor's StudioRoomView. Omit `onComment` to render read-only.
 */
export function StudioRoom({
  room,
  onComment,
  onOpenUser,
}: {
  room: StudioRoomState;
  onComment?: (text: string) => Promise<void>;
  onOpenUser?: (username: string) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = room.occupants.find((o) => o.role === "owner");
  const ownerStatus = owner
    ? owner.on_break
      ? "on a break"
      : owner.current_tool
        ? `practising · ${owner.current_tool}`
        : "warming up"
    : "";

  const send = async () => {
    const t = text.trim();
    if (!t || !onComment || busy) return;
    setBusy(true);
    try {
      await onComment(t);
      setText("");
    } catch {
      /* surfaced by the room going stale; keep the text so it can be retried */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="studio-room">
      <div className="studio-room-head">
        <span className="studio-room-count">
          {room.occupants.length} here{ownerStatus ? ` · ${ownerStatus}` : ""}
        </span>
      </div>

      <div className="studio-room-roster">
        {room.occupants.map((o) => (
          <button
            key={o.user.username}
            className="studio-room-person"
            onClick={() => onOpenUser?.(o.user.username)}
            disabled={!onOpenUser}
          >
            <MiniAvatar name={o.user.display_name} url={o.user.avatar} />
            <span className="studio-room-person-name">
              {o.user.display_name}
              {o.role === "owner" ? " ★" : ""}
            </span>
          </button>
        ))}
      </div>

      <div className="studio-room-comments">
        {room.comments.length === 0 ? (
          <p className="hint" style={{ margin: "4px 2px" }}>
            No messages yet{onComment ? " — say hi 👋" : ""}.
          </p>
        ) : (
          room.comments.map((c) => (
            <div className="studio-comment" key={c.id}>
              <MiniAvatar name={c.author.display_name} url={c.author.avatar} size={26} />
              <span className="studio-comment-body">
                <span className="studio-comment-meta">
                  <b>{c.author.display_name}</b> · {timeAgo(c.created_at)}
                </span>
                <span className="studio-comment-text">{c.text}</span>
              </span>
            </div>
          ))
        )}
      </div>

      {onComment && (
        <div className="studio-room-composer">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void send();
            }}
            placeholder="Say something…"
            maxLength={300}
            autoCapitalize="sentences"
          />
          <button className="tonal" onClick={() => void send()} disabled={busy || !text.trim()}>
            Send
          </button>
        </div>
      )}
    </div>
  );
}
