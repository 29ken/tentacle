/** Small pieces shared across the classroom views (class list + class tabs). */
import { useConnectivity } from "../state/useConnectivity.ts";
import { timeAgo } from "../community/timeago.ts";
import { useTf } from "../i18n.ts";

/** The resource-cache key for "my classes" — one place so every surface that
 *  refreshes the list (join, create, leave) invalidates the same entry. */
export const CLASSES_KEY = "community:classrooms";

/** Cache keys for one class's server data. Every classroom read is durable (see
 *  state/offlineCache), so a class you have opened before stays readable with no
 *  connection — collected here so the keys can't drift between the screen that
 *  writes one and the screen that reads it. */
export const classKey = (id: number): string => `community:class:${id}`;
export const classStudentsKey = (id: number): string => `community:class:${id}:students`;
export const classGradesKey = (id: number): string => `community:class:${id}:grades`;
export const myGradesKey = (id: number): string => `community:class:${id}:mygrades`;
export const assignmentProgressKey = (classId: number, assignmentId: number): string =>
  `community:class:${classId}:work:${assignmentId}:progress`;
export const assignmentCommentsKey = (
  classId: number,
  assignmentId: number,
  student?: string,
): string => `community:class:${classId}:work:${assignmentId}:comments:${student ?? "me"}`;

/**
 * The cache roots that hold what only a TEACHER of the class may see, to drop
 * when the account stops being one.
 *
 * A co-teacher is a promoted member (a consented teacher account, since the
 * promotion checks that — but a role handed out before it did may sit on a
 * student's), and the owner can demote them again. The
 * roster's practice stats, the gradebook, every assignment's turn-in roster and
 * the feedback threads addressed to students by name are all durable entries
 * under the class, and the only thing that ever purged them was leaving,
 * removal or the class going away. A demotion refetched the class detail and
 * nothing else — the student UI never asks for those keys again, so a demoted
 * co-teacher's iPad kept every classmate's marks and 28-day practice log on
 * disk under their account for as long as they stayed signed in. Keyed by role
 * change so a mere refresh under the same role drops nothing.
 *
 * The class detail's own key is not in the list: the caller is in the middle of
 * writing the refreshed detail to it, and a drop covering that key would refuse
 * the write (see resourceCache's tombstones).
 */
export function teacherCachesToDrop(
  classId: number,
  prevRole: string | undefined,
  nextRole: string,
): string[] {
  if (prevRole !== "teacher" || nextRole === "teacher") return [];
  return [
    classStudentsKey(classId),
    classGradesKey(classId),
    `community:class:${classId}:work`,
  ];
}

/**
 * "This is the copy we had, not necessarily what's there now."
 *
 * Shown when a class surface is painting cached data it couldn't revalidate. The
 * app already flags the disconnection globally (ui/OfflineBar), so this is the
 * quieter, local half: how old what you're reading is. Renders nothing while a
 * refresh is succeeding, so an online class page carries no clutter.
 */
export function SavedCopyNote({
  updatedAt,
  stale,
}: {
  /** When this data was last fetched (epoch ms), from the cached resource. */
  updatedAt: number | undefined;
  /** True when the latest revalidation didn't land (offline, or the fetch failed). */
  stale: boolean;
}) {
  const tf = useTf();
  if (!stale) return null;
  const age = updatedAt ? timeAgo(new Date(updatedAt).toISOString()) : "";
  // One sentence per shape, not a sentence assembled around the age: the pieces
  // rendered as separate text nodes, and the one carrying the age was a string
  // no dictionary could match, so a Korean class page read half-translated.
  return (
    <p className="hint" style={{ margin: "6px 0 0" }} role="status">
      {age
        ? tf("Saved on this device · last updated {age}. You'll see any changes when you're back online.", {
            age: age === "just now" ? tf("just now", {}) : tf("{age} ago", { age }),
          })
        : tf("Saved on this device. You'll see any changes when you're back online.", {})}
    </p>
  );
}

/**
 * Whether a classroom surface should present itself as a saved copy: it has data
 * to show, but the last attempt to refresh it didn't land. Being offline is the
 * usual cause; a failed request while nominally online counts too, because from
 * the reader's side those are the same thing.
 */
export function useSavedCopy(error: string | null, hasData: boolean): boolean {
  const online = useConnectivity((s) => s.online);
  return hasData && (!online || error !== null);
}

/**
 * What a class surface says when it has nothing cached AND can't reach the server
 * — the one case offline support genuinely can't paint over. Deliberately not the
 * old "check the server address in Settings", which blamed the setup for a subway
 * tunnel.
 */
export function OfflineEmptyNote({
  what,
}: {
  /** Already in the viewer's language — the caller passes it through tf, since a
   *  sentence built here is final text the translator never gets to match. */
  what: string;
}) {
  const online = useConnectivity((s) => s.online);
  const tf = useTf();
  return (
    <p className="hint" style={{ margin: 0 }}>
      {online
        ? tf("{what} couldn't be loaded. Pull down to try again.", { what })
        : tf(
            "You're offline, and {what} hasn't been saved on this device yet. It'll be here once you reconnect.",
            { what },
          )}
    </p>
  );
}

/** A musical-note glyph — marks an attached piece, echoing the chip in the feed. */
export function NoteIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
    </svg>
  );
}

/** 18px line glyphs for the class page's small controls. They live here rather
 *  than in ui/icons.tsx because those are fixed at 24px for the nav bar. */
const line = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Pencil — "Rename" on the banner, "New announcement" on the stream. */
export function PencilIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} {...line} aria-hidden="true">
      <path d="M4 20h4l10-10-4-4L4 16v4z" />
      <path d="M14 6l4 4" />
    </svg>
  );
}

/** Plus — "New assignment". */
export function PlusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} {...line} aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** The vertical ⋮ that opens the class code's actions. */
export function MoreIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="5" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="12" cy="19" r="1.8" />
    </svg>
  );
}

/** Corner brackets — blow the code up so a class can read it off the wall. */
export function ExpandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} {...line} aria-hidden="true">
      <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
    </svg>
  );
}

/** The drawing on the stream's empty state: a speech bubble that carries a bar
 *  of music, beside a metronome — "talk to your class", in this app's terms. */
export function StreamArt() {
  return (
    <svg
      className="stream-empty-art"
      viewBox="0 0 148 116"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* the bubble */}
      <path d="M14 12h74a8 8 0 0 1 8 8v40a8 8 0 0 1-8 8H44l-16 15V68h-14a8 8 0 0 1-8-8V20a8 8 0 0 1 8-8z" />
      {/* a bar of music inside it */}
      <path d="M26 30h56M26 42h56M26 54h56" opacity="0.45" />
      <path d="M48 52V26l16 4v22" />
      <ellipse cx="42" cy="53" rx="7" ry="5.5" fill="currentColor" stroke="none" />
      <ellipse cx="58" cy="57" rx="7" ry="5.5" fill="currentColor" stroke="none" />
      {/* the metronome */}
      <path d="M112 34h16l16 64H96l16-64z" />
      <path d="M120 92V44" />
      <rect x="112" y="56" width="16" height="8" rx="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The music motif washed across the class banner — five staff lines and a few
 *  notes, at low opacity, standing in for Google Classroom's themed photo. */
export function BannerArt() {
  return (
    <svg
      className="class-hero-art"
      viewBox="0 0 240 160"
      preserveAspectRatio="xMaxYMid slice"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="188" cy="34" r="58" strokeWidth="2.5" />
      <path d="M0 46h240M0 66h240M0 86h240M0 106h240M0 126h240" />
      <path d="M64 106V56l40 8v50M148 86V40l44 9v46" />
      <ellipse cx="56" cy="107" rx="10" ry="7.5" fill="currentColor" stroke="none" />
      <ellipse cx="96" cy="115" rx="10" ry="7.5" fill="currentColor" stroke="none" />
      <ellipse cx="140" cy="87" rx="10" ry="7.5" fill="currentColor" stroke="none" />
      <ellipse cx="184" cy="96" rx="10" ry="7.5" fill="currentColor" stroke="none" />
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
