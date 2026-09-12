/**
 * The Deep skin's stylesheets, as one lazily-loaded chunk.
 *
 * Both files are keyed on `html[data-skin="deep"]` (skins.css shapes the hero home
 * only a skin renders; deep.css is the Deep itself — ~250 kB between them) and used
 * to be imported statically from main.tsx, so every launch parsed a quarter-megabyte
 * of render-blocking CSS that could not match unless the player was on the Deep.
 * state/useTheme.ts imports this module the moment the skin becomes "deep" — at boot
 * with the Deep persisted, or when it is chosen in Settings — and sets the attribute
 * only once it has arrived, so nothing is ever painted half-styled.
 *
 * Nothing to export: importing the module is the load.
 */
import "./skins.css";
import "./deep.css";

export const loaded = true;
