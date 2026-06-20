/**
 * The Tentacle mark — matching the marketing site: a single-stroke spiral that
 * curls inward to a dot. Drawn stroke-first so the boot sequence can animate it
 * inking itself in (stroke-dashoffset). pathLength is normalised to 230 so the
 * existing dash animations (stroke-dasharray: 230) ink the whole curl.
 *
 * The whole mark is run through a low-frequency displacement filter so the
 * geometrically-perfect spiral gains a gentle hand-drawn wobble. Curl and dot
 * share the filter, so the dot is warped by the same field as the spiral around
 * it and stays centred to the line.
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
      {/* ponytail: static filter id — every Logo instance is identical, so url(#…) duplicates resolve harmlessly */}
      <defs>
        <filter id="logo-ink" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.06" numOctaves="2" seed="5" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.8" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
      <g filter="url(#logo-ink)">
        <path
          className="logo-curl"
          pathLength={230}
          d="M31.51 33.10 L31.36 33.15 L31.19 33.19 L31.02 33.21 L30.83 33.20 L30.64 33.17 L30.45 33.12 L30.25 33.04 L30.06 32.93 L29.87 32.80 L29.70 32.64 L29.53 32.46 L29.38 32.25 L29.25 32.02 L29.14 31.77 L29.06 31.50 L29.00 31.22 L28.97 30.91 L28.96 30.60 L29.00 30.28 L29.06 29.96 L29.16 29.63 L29.29 29.31 L29.47 28.99 L29.67 28.68 L29.91 28.38 L30.19 28.11 L30.50 27.85 L30.84 27.62 L31.21 27.42 L31.60 27.25 L32.02 27.11 L32.46 27.01 L32.92 26.96 L33.39 26.94 L33.87 26.97 L34.36 27.05 L34.84 27.17 L35.32 27.34 L35.80 27.56 L36.26 27.83 L36.70 28.14 L37.12 28.51 L37.51 28.91 L37.87 29.36 L38.19 29.84 L38.47 30.37 L38.71 30.92 L38.89 31.51 L39.03 32.12 L39.11 32.75 L39.13 33.39 L39.10 34.05 L39.00 34.70 L38.84 35.36 L38.62 36.01 L38.34 36.65 L38.00 37.27 L37.60 37.86 L37.13 38.42 L36.62 38.95 L36.04 39.43 L35.42 39.87 L34.76 40.25 L34.05 40.57 L33.31 40.84 L32.53 41.04 L31.73 41.17 L30.91 41.23 L30.08 41.21 L29.25 41.12 L28.41 40.96 L27.58 40.71 L26.77 40.39 L25.98 40.00 L25.23 39.52 L24.50 38.98 L23.82 38.37 L23.20 37.69 L22.63 36.95 L22.12 36.15 L21.68 35.31 L21.31 34.41 L21.02 33.48 L20.82 32.52 L20.69 31.53 L20.66 30.52 L20.72 29.50 L20.87 28.49 L21.11 27.48 L21.45 26.48 L21.87 25.51 L22.39 24.57 L22.99 23.68 L23.67 22.83 L24.44 22.04 L25.28 21.31 L26.19 20.66 L27.17 20.08 L28.20 19.59 L29.28 19.19 L30.40 18.88 L31.55 18.67 L32.73 18.56 L33.93 18.56 L35.13 18.67 L36.32 18.88 L37.51 19.20 L38.67 19.63 L39.79 20.16 L40.88 20.80 L41.91 21.54 L42.88 22.37 L43.78 23.29 L44.60 24.30 L45.33 25.38 L45.97 26.54 L46.51 27.75 L46.95 29.02 L47.27 30.33 L47.48 31.68 L47.56 33.04 L47.53 34.43 L47.37 35.81 L47.09 37.18 L46.69 38.54 L46.16 39.86 L45.51 41.14 L44.75 42.37 L43.87 43.53 L42.89 44.62 L41.81 45.62 L40.64 46.54 L39.38 47.35 L38.04 48.05 L36.64 48.63 L35.19 49.09 L33.68 49.42 L32.15 49.62 L30.59 49.68 L29.02 49.61 L27.46 49.40 L25.91 49.04 L24.38 48.55 L22.90 47.92 L21.47 47.15 L20.10 46.26 L18.81 45.25 L17.61 44.11 L16.50 42.87 L15.50 41.53 L14.62 40.09 L13.87 38.57 L13.24 36.98 L12.76 35.34 L12.42 33.64 L12.24 31.92 L12.20 30.17 L12.32 28.42 L12.60 26.67 L13.03 24.94 L13.62 23.25 L14.35 21.61 L15.24 20.03 L16.26 18.53 L17.42 17.11 L18.71 15.80 L20.12 14.60 L21.64 13.52 L23.25 12.57 L24.95 11.76 L26.73 11.11 L28.57 10.61 L30.45 10.27 L32.37 10.10 L34.30 10.10 L36.24 10.27 L38.17 10.61 L40.06 11.12 L41.92 11.80 L43.72 12.65 L45.44 13.66 L47.08 14.82 L48.62 16.13 L50.04 17.58 L51.34 19.15 L52.49 20.84 L53.50 22.64 L54.36 24.53 L55.04 26.49 L55.55 28.52 L55.89 30.60 L56.04 32.71 L56.00 34.83 L55.78 36.95 L55.36 39.05 L54.76 41.12 L53.98 43.14 L53.02 45.09 L51.88 46.96 L50.58 48.73"
          stroke="currentColor"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle className="logo-eye" cx="32" cy="32" r="2.9" fill="currentColor" />
      </g>
    </svg>
  );
}
