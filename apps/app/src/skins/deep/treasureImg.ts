/**
 * The hoard, photographed. Each honor maps to a real object shot on black and
 * cut to alpha, so the den and the ceremony show actual pearls, shells, glass
 * and bone instead of drawn approximations.
 *
 * Six rungs are still awaiting their own shot and borrow the closest relative,
 * marked SUBSTITUTE below — they get a distinguishing treatment in CSS
 * (`tr-lit`, `tr-tall`) so two rungs never read as the same object.
 */
import h1 from "./img/tr-h1.webp";
import h5 from "./img/tr-h5.webp";
import h10 from "./img/tr-h10.webp";
import h25 from "./img/tr-h25.webp";
import h50 from "./img/tr-h50.webp";
import h100 from "./img/tr-h100.webp";
import h250 from "./img/tr-h250.webp";
import h500 from "./img/tr-h500.webp";
import s3 from "./img/tr-s3.webp";
import s7 from "./img/tr-s7.webp";
import s14 from "./img/tr-s14.webp";
import s60 from "./img/tr-s60.webp";
import s100 from "./img/tr-s100.webp";
import cowrie from "./img/tr-aw-cowrie.webp";
import vertebra from "./img/tr-aw-vertebra.webp";
import skull from "./img/tr-aw-skull.webp";
import amphora from "./img/tr-aw-amphora.webp";
import bell from "./img/tr-aw-bell.webp";

/** artId → photograph. */
export const TREASURE_IMG: Record<string, string> = {
  // the accretion line
  h1,
  h5,
  h10,
  h25,
  h50,
  h100,
  h250,
  h500,
  h1000: h1, // SUBSTITUTE: the Pearl of the Deep, lit from within (tr-lit)
  // the light line
  s3,
  s7,
  s14,
  s30: s14, // SUBSTITUTE: the siphonophore strand
  s60,
  s100,
  s200: s60, // SUBSTITUTE: the Beacon (tr-tall)
  // the playing honors
  "aw-cowrie": cowrie,
  "aw-engraved": cowrie, // SUBSTITUTE: an engraved limpet
  "aw-shard": amphora, // SUBSTITUTE: a single amphora shard
  "aw-amphora": amphora,
  "aw-bell": bell,
  "aw-vertebra": vertebra,
  "aw-skull": skull,
  "aw-pebble": s3, // SUBSTITUTE: a shore-worn pebble
};

/** Rungs wearing a stand-in — the den tints them so they stay distinct. */
export const SUBSTITUTED = new Set(["h1000", "s30", "s200", "aw-engraved", "aw-shard", "aw-pebble"]);

export function treasureImg(artId: string): string | undefined {
  return TREASURE_IMG[artId];
}
