/**
 * Lives in its own module rather than Ceremony.tsx so that boot-path callers —
 * SkinHome asks it before animating the hero — don't statically pull in the
 * ceremony and, through it, the three.js stage. SkinHome renders on every
 * launch; three.js must load only when the den or a ceremony actually opens
 * (see vite.config.ts's manualChunks note on how a static path silently undoes
 * that split).
 */
export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
