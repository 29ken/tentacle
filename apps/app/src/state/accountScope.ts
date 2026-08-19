/**
 * Per-account namespacing of the on-device personal data (practice history,
 * XP/streaks, studio time, daily progress, the practice routine).
 *
 * Why: these stores used to live under single global localStorage keys, so the
 * device showed the same practice data to everyone — signed out, or signed in
 * as someone else — and worse, sign-in MERGED whatever was on the device into
 * the signing-in account's backup (one account's runs could leak into another
 * account on a shared device). Namespacing fixes both while keeping the app
 * local-first: practice still works fully offline; the account stays a synced
 * backup (see usePracticeSync).
 *
 * The model:
 *   • The ANONYMOUS scope is the bare legacy key ("tentacle.history.v1"), so a
 *     signed-out device keeps its data with no migration.
 *   • An account's scope suffixes the key with the username
 *     ("tentacle.history.v1::u:ken").
 *   • Sign-in switches the active scope and ABSORBS the anonymous bucket into
 *     the account once (runs practiced signed out on this device belong to
 *     whoever then signs in), then clears it. Another account's bucket is
 *     never read or merged.
 *   • Sign-out switches back to the (now empty) anonymous scope AND purges the
 *     account's on-device buckets (useCommunityAuth.signOut calls clearAccount).
 *     The server backup (usePracticeSync) is the source of truth and restores
 *     everything on the next sign-in, so nothing is lost — and no stale bucket
 *     survives for a recycled username to inherit on a shared device.
 *   • First run after this shipped: a signed-in device ADOPTS the legacy
 *     bare-key data into the signed-in account's scope (that is whose data it
 *     was); a signed-out device keeps it as the anonymous bucket.
 *
 * This module is a leaf: stores import scopedKey()/accountScope and register a
 * ScopedStore adapter; useCommunityAuth drives switchTo()/rename(). It must
 * not import any store (it peeks the persisted profile key directly).
 */

/** Where the active scope's owner is persisted: "" = anonymous, else username. */
export const SCOPE_KEY = "tentacle.scope.v1";

/** Mirrors useCommunityAuth's USER_KEY (read-only peek; no import to stay a leaf). */
const AUTH_USER_KEY = "tentacle.community.v1";

/** Every localStorage key that holds account-personal data. A store that adds
 *  a personal bucket must list its key here (adoption, absorption, and the
 *  anon clear-out iterate this list) AND register a ScopedStore adapter. */
export const SCOPED_BASES = [
  "tentacle.history.v1",
  "tentacle.history.sheets.v1",
  "tentacle.gamify.v1",
  "tentacle.studio.v1",
  "tentacle.dailyprogress.v1",
  "tentacle.practiceset.v2",
  "tentacle.practiceset.v1",
  // lessons registers a ScopedStore and uses scopedKey, but was missing here — so
  // clearAccount() never purged it on sign-out and first-run adoption skipped it.
  "tentacle.lessons.v1",
  "tentacle.lessons.langs.v1",
  // A recording captured but not yet transcribed. Points at audio in IndexedDB,
  // so it is personal data and must follow the account like the list itself.
  "tentacle.lessons.pending.v1",
  // Cache of the server's dated events, so offline reminder scheduling can ask
  // "is tonight a lesson night?". Personal data: must be purged on sign-out.
  "tentacle.studentevents.v1",
  // When this player last changed their strings — their instrument, not the
  // device's, so it must not follow the device to the next account.
  "tentacle.stringage.v1",
  // assignment id → the local library import of the teacher's PDF part (see
  // classroom/PartTurnIn). Assignment ids are global, so unscoped this handed the
  // next student on a shared device the previous one's copy, annotations included.
  "tentacle.classparts.v1",
  // The Deep skin's ceremony ledger (adoption date, collected honors, one-time
  // story beats) — personal progress, so it must not leak across accounts.
  "tentacle.deep.v1",
  // …and its honors store (clean-take awards observed durably, since the runs
  // list is a capped cache). Same reasoning.
  "tentacle.deep.awards.v1",
  "tentacle.deep.glimmers.v1",
  // How this player dressed Inky. It was a bare global key while the look was
  // considered a device preference, so a shared device showed everyone the same
  // customised Inky; now that it syncs with the account it must be scoped like
  // the rest of their data.
  "tentacle.deep.look.v1",
  // How the player's library is organised — folders, what is filed where, the order
  // they dragged each shelf into, and the names they typed over the catalogue's. These
  // were bare global keys while they never left the device; now that the shelf sync
  // uploads them (library/shelf/), a shared device must not hand one player's library
  // to the next. Everything here is in the account's shelf document, so the sign-out
  // purge loses nothing — the next sign-in restores it.
  "tentacle.library.folders",
  "tentacle.library.titles",
  // Generated fundamentals sheets: the specs, the graves for deleted ones, and the
  // once-ever flag for the planted sample. Same reasoning — and the sample flag in
  // particular is per-PLAYER, or their second device puts back the one they threw away.
  "tentacle.generatedSheets",
  "tentacle.generatedSheets.graves",
  "tentacle.generatedSheets.seeded",
  // The shelf sync's own bookkeeping: the rev it last agreed with the server, and the
  // manifest of pieces this account holds that the server does not already know about.
  "tentacle.library.shelf.v1",
] as const;

/** The slice of the Storage API we use (injectable for tests). */
export type ScopedStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What each personal-data store plugs into the scope manager. */
export interface ScopedStore {
  /** Re-read persisted state for the (new) active scope into the live store. */
  reload(): void;
  /** Merge the anonymous bucket into the freshly-reloaded account state and
   *  persist the result. `readAnon` returns the anonymous scope's raw value
   *  for a base key. Called once per anon→account sign-in, after reload() and
   *  before the anonymous keys are cleared. */
  absorbAnon(readAnon: (base: string) => string | null): void;
}

function detectStorage(): ScopedStorage | null {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function"
      ? localStorage
      : null;
  } catch {
    return null;
  }
}

export interface ScopeManager {
  /** The active scope's storage key for a base key (identity when anonymous). */
  scopedKey(base: string): string;
  /** Username owning the active scope, or null when anonymous. */
  owner(): string | null;
  register(store: ScopedStore): void;
  /** Activate an account's scope (sign-in) or the anonymous one (sign-out). */
  switchTo(username: string | null): void;
  /** Follow a username change — moves the account's bucket to the new name. */
  rename(from: string, to: string): void;
  /** Erase an account's on-device buckets (called on sign-out). The server
   *  backup (usePracticeSync) restores real data on the next sign-in, so this
   *  loses nothing — while ensuring a signed-out account leaves no cached bucket
   *  a recycled username could inherit on a shared device. No-op for null/empty. */
  clearAccount(username: string | null): void;
}

const suffixFor = (username: string): string => `::u:${encodeURIComponent(username)}`;

export function createScopeManager(storage: ScopedStorage | null): ScopeManager {
  const stores: ScopedStore[] = [];

  const get = (k: string): string | null => {
    try {
      return storage ? storage.getItem(k) : null;
    } catch {
      return null;
    }
  };
  const set = (k: string, v: string): void => {
    try {
      storage?.setItem(k, v);
    } catch {
      /* quota/disabled — scoping degrades, the app must not crash */
    }
  };
  const del = (k: string): void => {
    try {
      storage?.removeItem(k);
    } catch {
      /* ignore */
    }
  };
  /** Move a raw key, never clobbering an existing target. */
  const move = (from: string, to: string): void => {
    const v = get(from);
    if (v !== null && get(to) === null) set(to, v);
    if (v !== null) del(from);
  };

  const peekUsername = (): string | null => {
    try {
      const raw = get(AUTH_USER_KEY);
      const parsed = raw ? (JSON.parse(raw) as { user?: { username?: unknown } }) : null;
      return typeof parsed?.user?.username === "string" ? parsed.user.username : null;
    } catch {
      return null;
    }
  };

  // Resolve the active scope once, at startup.
  //  - No persisted scope yet (first run after this shipped): a signed-in
  //    device adopts the legacy bare keys into that account's scope.
  //  - A persisted scope that disagrees with the auth store (e.g. storage
  //    restored from a backup) defers to the auth store.
  let owner: string | null = null;
  if (storage) {
    const saved = get(SCOPE_KEY);
    const authUser = peekUsername();
    if (saved === null) {
      if (authUser) for (const base of SCOPED_BASES) move(base, base + suffixFor(authUser));
      owner = authUser;
    } else {
      owner = authUser; // trust auth; matches `saved` in every normal boot
    }
    set(SCOPE_KEY, owner ?? "");
  }

  const scopedKey = (base: string): string => (owner ? base + suffixFor(owner) : base);

  return {
    scopedKey,
    owner: () => owner,
    register: (s) => {
      stores.push(s);
    },
    switchTo: (username) => {
      const next = username || null;
      if (next === owner) return;
      const absorb = owner === null && next !== null && storage !== null;
      owner = next;
      set(SCOPE_KEY, owner ?? "");
      for (const s of stores) s.reload();
      if (absorb) {
        // Anonymous data lives under the bare base keys, still intact here.
        for (const s of stores) s.absorbAnon(get);
        for (const base of SCOPED_BASES) del(base);
      }
    },
    rename: (from, to) => {
      if (!from || !to || from === to) return;
      for (const base of SCOPED_BASES) move(base + suffixFor(from), base + suffixFor(to));
      if (owner === from) {
        // Same person, same data (already in memory) — just track the new keys.
        owner = to;
        set(SCOPE_KEY, to);
      }
    },
    clearAccount: (username) => {
      if (!username) return;
      for (const base of SCOPED_BASES) del(base + suffixFor(username));
    },
  };
}

/** The app-wide manager. In environments without storage (tests, disabled
 *  localStorage) it degrades gracefully: keys are unscoped and switching scope
 *  just reloads the stores (which are in-memory there anyway). */
export const accountScope: ScopeManager = createScopeManager(detectStorage());

/** Shorthand for the common call — the active scope's key for a base key. */
export const scopedKey = (base: string): string => accountScope.scopedKey(base);
