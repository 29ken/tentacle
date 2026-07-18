/**
 * RepertoirePicker — a bottom sheet for choosing the music behind a "Your piece"
 * step. It offers the two ways to do that in one place:
 *
 *   1. Upload a MusicXML file from the device (works signed in or out), and
 *   2. Pick from the signed-in player's saved repertoire (built in the Library
 *      via "Add to repertoire") without re-uploading.
 *
 * Either way it hands back { xml, title }, matching usePracticeSet's setPiece.
 * External (PDF-only) library entries aren't playable, so they're shown disabled.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.ts";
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
  const fileRef = useRef<HTMLInputElement>(null);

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

  const onFile = async (file: File) => {
    // Store the raw MusicXML text (uncompressed .musicxml/.xml); validated on play.
    setError(null);
    try {
      const xml = await file.text();
      onPick({ xml, title: file.name.replace(/\.[^.]+$/, "") });
    } catch {
      setError("Couldn't read that file. Pick a .musicxml or .xml file.");
    }
  };

  const pick = async (item: RepertoireItem) => {
    setLoadingId(item.id);
    setError(null);
    try {
      // musicxml_url is absolute (CDN) in prod — use the shared guard, don't re-prefix.
      const res = await fetch(api.libraryMusicXmlUrl(item));
      if (!res.ok) throw new Error(`Couldn't load "${item.title}" (${res.status}).`);
      const xml = await res.text();
      onPick({ xml, title: item.title });
    } catch (e) {
      setError((e as Error).message);
      setLoadingId(null);
    }
  };

  return (
    <div className="picker-scrim" role="dialog" aria-label="Choose your music" onClick={onClose}>
      <div className="picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong>Choose your music</strong>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <p className="form-error">{error}</p>}

        {/* Option 1 — upload, the simplest path and always available. */}
        <input
          ref={fileRef}
          type="file"
          accept=".musicxml,.xml,application/xml,text/xml"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = "";
          }}
        />
        <button className="primary picker-upload" onClick={() => fileRef.current?.click()}>
          Upload a music file
        </button>
        <p className="hint picker-upload-sub">MusicXML (.musicxml or .xml)</p>

        {/* Option 2 — your saved repertoire. */}
        <div className="picker-divider">
          <span>or pick from your repertoire</span>
        </div>

        {!user && (
          <p className="hint">Sign in (Account tab) and save pieces from the Library to build your repertoire.</p>
        )}
        {user && items === null && !error && <p className="hint">Loading…</p>}
        {user && items?.length === 0 && (
          <p className="hint">
            Nothing saved yet. Find a piece in the Library and tap “Add to repertoire”.
          </p>
        )}

        {items && items.length > 0 && (
          <ul className="picker-list">
            {items.map((item) => {
              // A PDF import is non-gradeable too — treat it like an external link here.
              const external = item.kind === "external" || item.kind === "pdf";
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
