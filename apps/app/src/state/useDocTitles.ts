import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";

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
 * ACCOUNT data, not device data: a name the player typed is exactly the sort of thing they
 * expect to find waiting on their iPad, so it rides the shelf sync (library/shelf/) with
 * the folders it sits beside. That means the same two obligations as useLibraryFolders —
 * every write is STAMPED so the merge can tell which device renamed it last, a CLEARED
 * name leaves a grave so the old name isn't handed back by the other device, and the key
 * is account-scoped so a shared device doesn't mix two players' names together.
 */
const KEY = "tentacle.library.titles";

interface Persisted {
  /** docKey -> the name the player gave it. Absent = show the source's own title. */
  titles: Record<string, string>;
  /** docKey -> when that name was last set. */
  stamps: Record<string, number>;
  /** docKey -> when a name was cleared (or its document deleted). */
  graves: Record<string, number>;
}

function readStamps(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(scopedKey(KEY)) || "{}") as unknown;
    if (!raw || typeof raw !== "object") return { titles: {}, stamps: {}, graves: {} };
    const src = raw as Partial<Persisted> & Record<string, unknown>;
    // Before names were synced this file stored the bare `docKey -> name` map at the top
    // level; read that shape too, so an upgrade keeps the names already typed.
    const rows = src.titles && typeof src.titles === "object" ? src.titles : src;
    const titles: Record<string, string> = {};
    for (const [key, name] of Object.entries(rows as Record<string, unknown>)) {
      if (typeof name === "string" && name.trim()) titles[key] = name;
    }
    return { titles, stamps: readStamps(src.stamps), graves: readStamps(src.graves) };
  } catch {
    return { titles: {}, stamps: {}, graves: {} };
  }
}

function save(state: Persisted): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(state));
  } catch {
    /* storage full / unavailable — a custom name is best-effort, the piece still opens */
  }
}

interface DocTitlesState extends Persisted {
  /** Name a document. A blank name CLEARS the override, restoring the source's title —
   *  that's the way back out, since the original is never overwritten. */
  retitle: (docKey: string, name: string) => void;
  /** Drop a document's name (it was deleted). */
  forget: (docKey: string) => void;
  /** Replace everything with the account's merged copy (library/shelf). */
  hydrate: (next: Persisted) => void;
}

export const useDocTitles = create<DocTitlesState>((set, get) => {
  /** Persist a name change with the stamp that lets the other device order it against
   *  its own. Clearing a name buries the key instead of stamping it. */
  const commit = (docKey: string, name: string | null): void => {
    const now = Date.now();
    const titles = { ...get().titles };
    const stamps = { ...get().stamps };
    const graves = { ...get().graves };
    if (name) {
      titles[docKey] = name;
      stamps[docKey] = now;
      delete graves[docKey];
    } else {
      delete titles[docKey];
      graves[docKey] = now;
      delete stamps[docKey];
    }
    const next = { titles, stamps, graves };
    save(next);
    set(next);
  };

  return {
    ...load(),

    retitle: (docKey, name) => commit(docKey, name.trim() || null),

    forget: (docKey) => {
      if (!(docKey in get().titles)) return; // no override — no new object, no re-render
      commit(docKey, null);
    },

    hydrate: (next) => {
      save(next);
      set(next);
    },
  };
});

/** Follow the signed-in account: re-read on a scope switch, and fold in the names typed
 *  before signing in (account-first, so an existing account's names are never replaced by
 *  whatever the device happened to be carrying). */
accountScope.register({
  reload: () => {
    useDocTitles.setState(load());
  },
  absorbAnon: (readAnon) => {
    let anon: Record<string, unknown>;
    try {
      anon = JSON.parse(readAnon(KEY) || "{}") as Record<string, unknown>;
    } catch {
      return;
    }
    const rows = (anon.titles && typeof anon.titles === "object" ? anon.titles : anon) as Record<string, unknown>;
    const cur = useDocTitles.getState();
    const titles = { ...cur.titles };
    const stamps = { ...cur.stamps };
    const anonStamps = readStamps(anon.stamps);
    for (const [key, name] of Object.entries(rows)) {
      if (typeof name !== "string" || !name.trim() || key in titles) continue;
      titles[key] = name;
      if (anonStamps[key]) stamps[key] = anonStamps[key];
    }
    useDocTitles.getState().hydrate({ titles, stamps, graves: cur.graves });
  },
});
