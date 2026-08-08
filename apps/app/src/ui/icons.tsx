/** Minimal 24px line icons (Material-style) for the navigation bar. */
type IconProps = { filled?: boolean };

const base = {
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function TuneIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="17" x2="20" y2="17" />
      <circle cx="9" cy="7" r="2.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="17" r="2.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function TargetIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function PlayIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M8 6.5v11l9-5.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function PauseIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M9 6v12M15 6v12" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function MetronomeIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      {/* Trapezoid body with a swinging pendulum arm. */}
      <path d="M10 3 h4 l4 18 H6 Z" />
      <line x1="8.5" y1="15" x2="15.5" y2="15" />
      <line x1="12" y1="14.5" x2="14.5" y2="6.5" />
    </svg>
  );
}

export function ScoreIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <line x1="6" y1="20" x2="6" y2="13" />
      <line x1="12" y1="20" x2="12" y2="8" />
      <line x1="18" y1="20" x2="18" y2="11" />
    </svg>
  );
}

export function SearchIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
    </svg>
  );
}

export function GearIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.4 1a7.6 7.6 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.6A7.6 7.6 0 0 0 7 6.6l-2.4-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.4-1a7.6 7.6 0 0 0 2.6 1.5l.4 2.6h4l.4-2.6a7.6 7.6 0 0 0 2.6-1.5l2.4 1 2-3.4z" />
    </svg>
  );
}

export function BellIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </svg>
  );
}

export function ChevronRightIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function CheckIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 6.5" />
    </svg>
  );
}

export function ClockIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

/** Achievements — a two-handled cup on a stem. */
export function TrophyIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M7 4h10v5a5 5 0 0 1-10 0z" />
      <path d="M7 6H4.5A2.5 2.5 0 0 0 7 8.5" />
      <path d="M17 6h2.5A2.5 2.5 0 0 1 17 8.5" />
      <path d="M12 14v5M9.5 19h5" />
    </svg>
  );
}

export function TuningForkIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      {/* Two prongs joined by a U, with a stem dropping from the bend. */}
      <path d="M9 3v8" />
      <path d="M15 3v8" />
      <path d="M9 11a3 3 0 0 0 6 0" />
      <path d="M12 14v7" />
    </svg>
  );
}

export function ArrowLeftIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <line x1="19" y1="12" x2="5" y2="12" />
      <path d="M11 6l-6 6 6 6" />
    </svg>
  );
}

/** Community — two people, the nearer one in front. */
export function PeopleIcon({ filled }: IconProps) {
  // Heads fill, shoulders stay stroked — the same split PersonIcon uses, so the
  // two tabs that show a person read as one family in both states.
  const head = filled ? "currentColor" : "none";
  return (
    <svg {...base} aria-hidden="true">
      <circle cx="9" cy="8" r="3.2" fill={head} />
      <path d="M3.5 19c.7-3 2.9-4.6 5.5-4.6s4.8 1.6 5.5 4.6" />
      <circle cx="16.8" cy="9.5" r="2.4" fill={head} />
      <path d="M15.7 14.6c2.3.2 4.1 1.6 4.8 4.4" />
    </svg>
  );
}

export function HeartIcon({ filled }: IconProps) {
  return (
    <svg {...base} fill={filled ? "currentColor" : "none"} aria-hidden="true">
      <path d="M12 20.5 4.7 13a4.6 4.6 0 0 1 0-6.5 4.4 4.4 0 0 1 6.3 0l1 1 1-1a4.4 4.4 0 0 1 6.3 0 4.6 4.6 0 0 1 0 6.5Z" />
    </svg>
  );
}

export function CommentIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.2 0-2.4-.3-3.4-.8L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5Z" />
    </svg>
  );
}

export function HomeIcon({ filled }: IconProps) {
  return (
    <svg {...base} fill={filled ? "currentColor" : "none"} aria-hidden="true">
      <path d="M4 11.5 12 4l8 7.5" />
      <path d="M6 10.5V20h12v-9.5" />
    </svg>
  );
}

/** Karaoke / play-along — a vocal-style mic on a stand. */
export function MicIcon({ filled }: IconProps) {
  return (
    <svg {...base} fill="none" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill={filled ? "currentColor" : "none"} />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="9" y1="21" x2="15" y2="21" />
    </svg>
  );
}

/** Library — a stack of books on a shelf. */
export function BookIcon({ filled }: IconProps) {
  // Only the two upright spines fill. The leaning book overlaps the second one,
  // so filling it too would merge them into one blob at 24px — same reason
  // MicIcon fills its capsule but not the stand.
  const spine = filled ? "currentColor" : "none";
  return (
    <svg {...base} aria-hidden="true">
      <rect x="4" y="4" width="5" height="16" rx="1" fill={spine} />
      <rect x="11" y="4" width="5" height="16" rx="1" fill={spine} />
      <path d="M17.5 5.2l2.8.7-3.3 14.6-2.8-.7" />
    </svg>
  );
}

/** Account — a single person silhouette. */
export function PersonIcon({ filled }: IconProps) {
  return (
    <svg {...base} fill="none" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" fill={filled ? "currentColor" : "none"} />
      <path d="M5 20c.8-3.8 3.5-5.8 7-5.8s6.2 2 7 5.8" />
    </svg>
  );
}

/** Box-with-up-arrow: the universal "share / export / save out" glyph. */
export function ShareIcon(_: IconProps) {
  return (
    <svg {...base} aria-hidden="true">
      <path d="M12 3v12" />
      <path d="M8 7l4-4 4 4" />
      <path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7" />
    </svg>
  );
}
