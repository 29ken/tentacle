/**
 * The Tentacle mark — Inky himself, carrying a thin white rim.
 *
 * The rim is the whole trick: Inky is near-black, so on a dark surface an
 * un-outlined mark disappears. The rim only asserts itself against dark, and
 * reads as a sticker edge on the light surfaces — so ONE asset serves both
 * themes and there is no light/dark pair to keep in sync.
 *
 * It's a raster, so the stroke-dash "ink-in" the old spiral used cannot apply —
 * there is no stroke to draw. The boot and welcome logos simply appear; the rest
 * of the boot ceremony (the word, the veil) still runs on BOOT_TIMING in App.tsx.
 */
import octopus from "./octopus.png";

export function Logo({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <img
      src={octopus}
      width={size}
      height={size}
      className={className}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
