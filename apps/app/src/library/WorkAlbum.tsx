import { useEffect, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { movementLabel, type WorkGroup } from "./groupMovements.ts";
import { CoverTile } from "./CoverTile.tsx";

interface WorkAlbumProps {
  work: WorkGroup;
  onBack: () => void;
  /** Open one piece of the collection (LibraryDetail). */
  onOpen: (score: LibraryScore) => void;
}

/**
 * A multi-movement work as an album-style collection page: cover + title
 * header, badges, a piece count, then every movement as a formatted piece row.
 * The search list seeds the movements it happened to load; the full ordered
 * list is fetched here so the count and order are the work's real ones.
 */
export function WorkAlbum({ work, onBack, onOpen }: WorkAlbumProps) {
  const [movements, setMovements] = useState<LibraryScore[]>(work.movements);

  useEffect(() => {
    let cancelled = false;
    setMovements(work.movements);
    api
      .workMovements(work.workUid)
      .then((movs) => {
        if (!cancelled && movs.length) setMovements(movs);
      })
      .catch(() => {}); // keep the seeded movements on failure
    return () => {
      cancelled = true;
    };
  }, [work]);

  const playable = movements.some((m) => m.kind !== "external");
  return (
    <div className="panel">
      <div className="row">
        <button className="text-btn" onClick={onBack}>
          ← Library
        </button>
        <span className="hint">{work.source}</span>
      </div>

      <div className="album-header">
        <CoverTile size="hero" title={work.title} composer={work.composer} />
        <div className="album-id">
          <h2 className="library-title">{work.title}</h2>
          {work.composer && <p className="album-composer">{work.composer}</p>}
          <div className="album-badges">
            <span className="badge-work">Collection</span>
            {playable && <span className="tag-chip tag-play">Playable</span>}
            {work.instrument && <span className="tag-chip">{work.instrument}</span>}
          </div>
        </div>
      </div>

      <p className="album-count">
        {movements.length} piece{movements.length === 1 ? "" : "s"}
      </p>

      <ul className="album-pieces">
        {movements.map((m, i) => (
          <li key={m.uid}>
            <button className="album-piece" onClick={() => onOpen(m)}>
              <span className="library-movement-num">{m.movement_number ?? i + 1}</span>
              <span className="album-piece-body">
                <span className="album-piece-name">{movementLabel(work, m)}</span>
                {(m.composer ?? work.composer) && (
                  <span className="library-card-composer">{m.composer ?? work.composer}</span>
                )}
                <span className="library-card-tags">
                  {m.kind === "external" ? (
                    <span className="tag-chip">PDF</span>
                  ) : (
                    <span className="tag-chip tag-play">Playable</span>
                  )}
                  {m.is_solo && <span className="tag-chip tag-solo">Solo</span>}
                  {m.instrument && <span className="tag-chip">{m.instrument}</span>}
                </span>
              </span>
              <span className="album-piece-chevron" aria-hidden="true">
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
