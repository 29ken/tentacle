/**
 * The hoard, as toys. Ken's photoreal batch read as a different world from the
 * vinyl Inky, so every honor is now a stylised toy miniature shot on black and
 * cut to alpha — the same material language as the character.
 *
 * Four rungs are still awaiting their own piece and borrow the closest
 * relative, marked SUBSTITUTED; the den tints those so no two read alike.
 */
import pearl0 from "./img/ty-pearl-0.webp";
import pearl1 from "./img/ty-pearl-1.webp";
import pearl2 from "./img/ty-pearl-2.webp";
import pearl3 from "./img/ty-pearl-3.webp";
import pearl4 from "./img/ty-pearl-4.webp";
import shell0 from "./img/ty-shell-0.webp";
import shell1 from "./img/ty-shell-1.webp";
import shell2 from "./img/ty-shell-2.webp";
import shell3 from "./img/ty-shell-3.webp";
import shell4 from "./img/ty-shell-4.webp";
import light0 from "./img/ty-light-0.webp";
import light1 from "./img/ty-light-1.webp";
import light2 from "./img/ty-light-2.webp";
import light3 from "./img/ty-light-3.webp";
import light4 from "./img/ty-light-4.webp";
import relic0 from "./img/ty-relic-0.webp";
import relic1 from "./img/ty-relic-1.webp";
import relic2 from "./img/ty-relic-2.webp";
import relic3 from "./img/ty-relic-3.webp";
import relic4 from "./img/ty-relic-4.webp";

/** artId → toy miniature. */
export const TREASURE_IMG: Record<string, string> = {
  // the accretion line — pearls give way to spiral shells as the hours mount
  h1: pearl0,
  h5: pearl1,
  h10: pearl2,
  h25: pearl3,
  h50: pearl4,
  h100: shell0,
  h250: shell1,
  h500: shell2,
  h1000: shell3,
  // the light line
  s3: light0, // sea glass with an ember in it
  s7: light1, // the netted float
  s14: light2, // the vial of plankton
  s30: light2, // SUBSTITUTE: the siphonophore strand
  s60: light3, // the lantern
  s100: light4, // the lighthouse lens
  s200: light3, // SUBSTITUTE: the Beacon
  // the playing honors
  "aw-cowrie": shell4,
  "aw-engraved": shell4, // SUBSTITUTE: an engraved limpet
  "aw-vertebra": relic0,
  "aw-skull": relic1,
  "aw-shard": relic2,
  "aw-amphora": relic3,
  "aw-bell": relic4,
  "aw-pebble": light0, // SUBSTITUTE: a shore-worn pebble
};

/** Rungs wearing a stand-in — the den tints them so they stay distinct. */
export const SUBSTITUTED = new Set(["s30", "s200", "aw-engraved", "aw-pebble"]);

export function treasureImg(artId: string): string | undefined {
  return TREASURE_IMG[artId];
}
