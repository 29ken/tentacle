import { composerSurname, coverTone } from "./cover.ts";

interface CoverTileProps {
  title: string;
  composer?: string | null;
  /** "thumb" (list rows) or "hero" (collection page header). */
  size?: "thumb" | "hero";
}

/**
 * Generated album-style cover: a deep edition-plate tone (hashed from the piece
 * identity, so a piece always keeps its cover) framing the composer's surname —
 * hero covers add the work title. Stands in for artwork the catalog doesn't have.
 */
export function CoverTile({ title, composer, size = "thumb" }: CoverTileProps) {
  const name = composerSurname(composer) ?? title.split(/\s+/)[0] ?? "?";
  const tone = coverTone(`${composer ?? ""}|${title}`);
  return (
    <span className={`cover-tile cover-${size} cover-tone-${tone}`} aria-hidden="true">
      <span className="cover-frame">
        <span className="cover-name">{name}</span>
        {size === "hero" && <span className="cover-title">{title}</span>}
      </span>
    </span>
  );
}
