import { create } from "zustand";

/**
 * The names the player has given the pieces in their library.
 *
 * A catalogue piece's title belongs to the catalogue — "Sonata No. 2 in A minor, BWV 1003"
 * is what the corpus calls it, and it is what every other copy of it is called. But the
 * player's own library is theirs to label ("Bach a-minor — recital"), so the ⋯ menu's
 * Rename writes here: a docKey -> name override, applied over the merged document list
 * (see library/libraryDocs.ts). Nothing about the underlying score changes — un-name it and
 * the catalogue title comes straight back.
 *
 * Only MusicXML-backed pieces need this. A local scan is genuinely the device's own file,
 * so renaming one writes to useImports (the same store the reader's tap-to-rename uses)
 * rather than shadowing it here — see library/bulkActions.renameDoc.
 *
 * Device-local + persisted to localStorage, exactly like the folders it sits beside
 * (useLibraryFolders); a name is organisation, not account data.
 */
const KEY = "tentacle.library.titles";

function load(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, string> = {};
    for (const [key, name] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof name === "string" && name.trim()) out[key] = name;
    }
    return out;
  } catch {
    return {};
  }
}

function save(titles: Record<string, string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(titles));
  } catch {
    /* storage full / unavailable — a custom name is best-effort, the piece still opens */
  }
}

interface DocTitlesState {
  /** docKey -> the name the player gave it. Absent = show the source's own title. */
  titles: Record<string, string>;
  /** Name a document. A blank name CLEARS the override, restoring the source's title —
   *  that's the way back out, since the original is never overwritten. */
  retitle: (docKey: string, name: string) => void;
  /** Drop a document's name (it was deleted). */
  forget: (docKey: string) => void;
}

export const useDocTitles = create<DocTitlesState>((set, get) => ({
  titles: load(),

  retitle: (docKey, name) => {
    const next = name.trim();
    const titles = { ...get().titles };
    if (next) titles[docKey] = next;
    else delete titles[docKey];
    save(titles);
    set({ titles });
  },

  forget: (docKey) => {
    if (!(docKey in get().titles)) return; // no override — no new object, no re-render
    const titles = { ...get().titles };
    delete titles[docKey];
    save(titles);
    set({ titles });
  },
}));
