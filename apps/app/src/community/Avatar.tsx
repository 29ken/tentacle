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
