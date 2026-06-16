/**
 * RepertoirePicker — a bottom sheet that lists the signed-in player's saved
 * repertoire (built in the Library via "Add to repertoire") so they can drop a
 * piece into the daily practice set without re-uploading MusicXML.
 *
 * Picking an item fetches its MusicXML text from the server and hands it back as
 * { xml, title }, matching the existing uploaded-piece flow (usePracticeSet's
 * setPiece). External (PDF-only) library entries aren't playable, so they're
 * shown disabled.
 */
import { useEffect, useState } from "react";
import { apiBaseUrl } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";

interface RepertoirePickerProps {
  onPick: (piece: { xml: string; title: string }) => void;
  onClose: () => void;
}

export function RepertoirePicker({ onPick, onClose }: RepertoirePickerProps) {
  const user = useCommunityAuth((s) => s.user);
  const [items, setItems] = useState<RepertoireItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<number | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    community
      .repertoire(user.username)
      .then((r) => !cancelled && setItems(r.repertoire))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [user]);

  const pick = async (item: RepertoireItem) => {
    setLoadingId(item.id);
    setError(null);
    try {
      const res = await fetch(`${apiBaseUrl()}${item.musicxml_url}`);
      if (!res.ok) throw new Error(`Couldn't load "${item.title}" (${res.status}).`);
      const xml = await res.text();
      onPick({ xml, title: item.title });
    } catch (e) {
      setError((e as Error).message);
      setLoadingId(null);
    }
  };

  return (
    <div className="picker-scrim" role="dialog" aria-label="Choose from your repertoire" onClick={onClose}>
      <div className="picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong>Your repertoire</strong>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>

        {!user && (
          <p className="hint">Sign in (Account tab) and save pieces from the Library to build your repertoire.</p>
        )}
        {user && error && <p className="form-error">{error}</p>}
        {user && items === null && !error && <p className="hint">Loading…</p>}
        {user && items?.length === 0 && (
          <p className="hint">
            Nothing saved yet. Find a piece in the Library and tap “Add to repertoire”.
          </p>
        )}

        {items && items.length > 0 && (
          <ul className="picker-list">
            {items.map((item) => {
              const external = item.kind === "external";
              return (
                <li key={item.id}>
                  <button
                    className="picker-row"
                    onClick={() => pick(item)}
                    disabled={external || loadingId !== null}
                  >
                    <span className="picker-row-text">
                      <span className="picker-row-title">{item.title}</span>
                      <span className="picker-row-sub">
                        {[item.composer, item.instrument].filter(Boolean).join(" · ") ||
                          item.source}
                      </span>
                    </span>
                    <span className="picker-row-go">
                      {external ? "PDF" : loadingId === item.id ? "…" : "Add"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
