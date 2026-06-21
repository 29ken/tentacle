/**
 * The Tentacle mark — a clean geometric spiral of nested semicircle arcs that
 * curls inward to a dot: a tentacle's curl, a fermata's arc, a clef's eye. Drawn
 * stroke-first so the boot sequence can ink it in (stroke-dashoffset); pathLength
 * is normalised to 230 so the existing dash animations ink the whole curl.
 */
export function Logo({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        className="logo-curl"
        pathLength={230}
        d="M56 32 A24 24 0 0 1 8 32 A18 18 0 0 1 44 32 A12 12 0 0 1 20 32 A8 8 0 0 1 36 32 A5 5 0 0 1 26 32"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle className="logo-eye" cx="29.5" cy="32" r="3.6" fill="currentColor" />
    </svg>
  );
}
