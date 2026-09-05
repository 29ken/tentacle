/**
 * MusicPicker — the bottom sheet behind "Choose music" on a practice-set `piece`
 * step.
 *
 * It shows THE LIBRARY, and it shows all of it. The same merged document list
 * the Library tab renders (library/useLibraryDocs) — imported notation, saved
 * repertoire, offline downloads, generated fundamentals sheets AND scans —
 * under the names the player gave them. It used to read only the server's
 * saved-repertoire rows, one of those six sources: that is why the options here
 * never matched the library the player was looking at, and why a PDF or a
 * scanned sheet could not be chosen at all (they were listed disabled, if the
 * account happened to hold them, and scans were not listed at all).
 *
 * A pick hands back a REFERENCE to the document (see PieceRef), not a copy of
 * its bytes — so the step and the library row stay the same piece. Uploading a
 * file straight from the device is still here, for music the library hasn't got.
 *
 * Documents this device cannot open are shown, not hidden, and disabled: a
 * scan whose file lives on the player's other phone, and an external catalogue
 * link that only ever pointed out to IMSLP. Hiding them would read as "that
 * piece isn't in my library", which is the bug this screen just fixed.
 */
import { useMemo, useRef, useState } from "react";
import { useLibraryDocs, type LibraryDoc } from "../library/useLibraryDocs.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import type { PieceRef } from "../state/usePracticeSet.ts";

/** What the sheet hands back: a library document, or a one-off upload. */
export type MusicChoice =
  | { via: "library"; ref: PieceRef; title: string }
  | { via: "upload"; xml: string; title: string };

interface MusicPickerProps {
  onPick: (choice: MusicChoice) => void;
  onClose: () => void;
  /** The document key the step already points at, so its row reads as chosen. */
  current?: string;
}

/** Why a document can't be attached, or null when it can. */
function blockedReason(doc: LibraryDoc): string | null {
  if (doc.elsewhere) return "On another device";
  if (doc.kind === "pdf") return doc.scan ? null : "Unavailable";
  if (doc.score?.kind === "external") return "Link only";
  return doc.score ? null : "Unavailable";
}

/** One line under the title: who wrote it, what kind of document it is, and
 *  whether it's pinned for offline use — the same facts the library tile shows. */
function docSub(doc: LibraryDoc): string {
  const bits: string[] = [];
  if (doc.composer) bits.push(doc.composer);
  if (doc.kind === "pdf") {
    const pages = doc.scan?.pageCount ?? 0;
    bits.push(pages ? `Scan · ${pages} page${pages === 1 ? "" : "s"}` : "Scan");
  } else if (doc.origin === "generated") {
    bits.push("Fundamentals sheet");
  } else if (doc.score?.kind === "external") {
    bits.push("External link");
  } else {
    bits.push("Notation");
  }
  if (doc.offline) bits.push("Offline");
  return bits.join(" · ");
}

/** The reference a chosen document becomes. Scans carry the id the reader opens;
 *  notation carries the row the play screen opens, exactly as the Library hands
 *  it over — so a step starts through the same door as the Library's own Play. */
function refFor(doc: LibraryDoc): PieceRef | null {
  if (doc.kind === "pdf") {
    return doc.scan ? { docKey: doc.key, kind: "pdf", scanId: doc.scan.id } : null;
  }
  return doc.score ? { docKey: doc.key, kind: "score", score: doc.score } : null;
}

export function MusicPicker({ onPick, onClose, current }: MusicPickerProps) {
  const user = useCommunityAuth((s) => s.user);
  const { docs, loading } = useLibraryDocs();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(
      (d) =>
        d.title.toLowerCase().includes(q) || (d.composer ?? "").toLowerCase().includes(q),
    );
  }, [docs, query]);

  const onFile = async (file: File) => {
    // Store the raw MusicXML text (uncompressed .musicxml/.xml); validated on play.
    setError(null);
    try {
      const xml = await file.text();
      onPick({ via: "upload", xml, title: file.name.replace(/\.[^.]+$/, "") });
    } catch {
      setError("Couldn't read that file. Pick a .musicxml or .xml file.");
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

        {/* Your library first — it's where the music already is. */}
        {docs.length > 3 && (
          <div className="piece-picker-search">
            <input
              type="search"
              value={query}
              placeholder="Search your library"
              aria-label="Search your library"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}

        {docs.length === 0 && loading && <p className="hint">Loading your library…</p>}
        {docs.length === 0 && !loading && (
          <p className="hint">
            Your library is empty. Add music in the Library tab — or upload a file below.
          </p>
        )}
        {docs.length > 0 && shown.length === 0 && <p className="hint">Nothing matches “{query}”.</p>}

        {shown.length > 0 && (
          <ul className="picker-list">
            {shown.map((doc) => {
              const blocked = blockedReason(doc);
              const chosen = current != null && doc.key === current;
              return (
                <li key={doc.key}>
                  <button
                    className={chosen ? "picker-row picker-row-on" : "picker-row"}
                    disabled={blocked !== null}
                    onClick={() => {
                      const ref = refFor(doc);
                      if (ref) onPick({ via: "library", ref, title: doc.title });
                    }}
                  >
                    <span className="picker-row-text">
                      <span className="picker-row-title">{doc.title}</span>
                      <span className="picker-row-sub">{docSub(doc)}</span>
                    </span>
                    <span className="picker-row-go">
                      {blocked ?? (chosen ? "Chosen" : "Add")}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {!user && (
          <p className="hint">Sign in (Account tab) to see music saved to your account.</p>
        )}

        {/* Then the escape hatch for music that isn't in the library yet. */}
        <div className="picker-divider">
          <span>or upload a file</span>
        </div>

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
      </div>
    </div>
  );
}
