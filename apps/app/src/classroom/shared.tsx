/** Small pieces shared across the classroom views (class list + class tabs). */

/** The resource-cache key for "my classes" — one place so every surface that
 *  refreshes the list (join, create, leave) invalidates the same entry. */
export const CLASSES_KEY = "community:classrooms";

/** A musical-note glyph — marks an attached piece, echoing the chip in the feed. */
export function NoteIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
    </svg>
  );
}

/** Initial-letter tonal circle (the class views don't need avatar images). */
export function ClassAvatar({ name, size = 36, url }: { name: string; size?: number; url?: string }) {
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.44 }}>
      {url ? <img src={url} alt="" className="avatar-img" /> : letter}
    </span>
  );
}

/** Today as the local "YYYY-MM-DD" — the shape `due_at` is stored in, so a due
 *  date compares as a plain string (UTC would flip "due today" overnight). */
export function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
