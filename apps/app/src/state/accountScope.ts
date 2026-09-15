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
 *     the account once, then clears it. Another account's bucket is never read
 *     or merged. Absorption used to be silent, on the premise that runs
 *     practiced signed out on this device belong to whoever then signs in —
 *     true of a personal phone, false of a shared one. On a class iPad where
 *     four students practise signed out the anonymous bucket is ONE pile with
 *     no separation in it, and the first of them to sign in took the lot:
 *     studio minutes SUMMED, history unioned, streak/XP at the pile's maximum,
 *     and then synced up to the server as theirs. So when the bucket holds real
 *     practice, absorption now PAUSES and asks — pendingClaim() surfaces the
 *     question and resolveClaim() merges or drops it (account/ClaimAnonPrompt).
 *     A bucket with nothing worth claiming still absorbs silently, so the
 *     ordinary phone sign-in is unchanged. "Real practice" is not only minutes
 *     and takes: the marks drawn on a score and the scans imported onto the
 *     device are a student's work too, and a claim that could not see them
 *     absorbed — or, answered "no", destroyed — them without a word.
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

/** Set to the username that owes an answer while a claim is unresolved. Persisted
 *  so a kill mid-prompt re-asks on the next launch instead of stranding the
 *  anonymous bucket for ever: absorption only ever fires on an anon→account
 *  switch, so without this marker the question could never come back. */
export const CLAIM_KEY = "tentacle.scope.claim.v1";

/** Mirrors useCommunityAuth's USER_KEY (read-only peek; no import to stay a leaf). */
const AUTH_USER_KEY = "tentacle.community.v1";

/**
 * Set (per account) when a sign-out could not upload the practice the server had not
 * received — offline, a token already dead, or a server refusing it until a parent
 * consents. While it is set, clearAccount() leaves the PRACTICE_BASES and the durable
 * practice stores in place under that account's own scope, where nothing but that
 * account signing back in can read them; the sync then merges and uploads them and
 * releases the hold. The alternative was what used to happen: an offline session
 * purged before it was ever uploaded (audit b3#48; Ken: sync first, keep it if that
 * fails, never attach it to another account).
 *
 * The VALUE is the holder's registration stamp (the profile's created_at), not a flag.
 * Scopes are keyed by username and usernames are recyclable: the child who deleted
 * her account at the end of term, or whose sign-out could never upload, leaves buckets
 * under ::u:<name>, and a new student registering the same handle on that iPad would
 * otherwise sign straight into them and upload her history as his. settleHold()
 * compares the stamp on sign-in and purges a hold that belongs to someone else. "1"
 * is what a build before the stamp wrote — an unknown holder, kept on the benefit of
 * the doubt.
 */
export const PRACTICE_HOLD_KEY = "tentacle.practice.hold.v1";

/**
 * The same, for the library shelf (library/shelf/shelfSync): folders, filing, order,
 * names, generated sheets and the manifest of what this device holds. Its push has the
 * same shape as the practice one — a debounce inside an effect keyed on the token — and
 * the same failure: an edit made inside the debounce, offline, or while the server
 * refuses the account's writes until a parent consents, existed on this device only,
 * and sign-out erased it and restored the older server shelf next time. Held under
 * the account's own scope for the same reasons and with the same owner stamp.
 */
export const LIBRARY_HOLD_KEY = "tentacle.library.hold.v1";

/** The buckets a sign-out keeps while a practice hold is set: everything the practice
 *  snapshot uploads (usePracticeSync), plus the studio clock's day buckets, which have
 *  no server copy at all and are the minutes the player watched accrue. */
export const PRACTICE_BASES = new Set([
  "tentacle.history.v1",
  "tentacle.history.sheets.v1",
  "tentacle.gamify.v1",
  // A claimed signed-out bucket the account's backup has not been added to yet (see
  // useGamification.absorbAnonGamify) — practice the server never received, by definition.
  "tentacle.gamify.pending.v1",
  "tentacle.studio.v1",
  "tentacle.dailyprogress.v1",
  "tentacle.deep.v1",
  "tentacle.deep.awards.v1",
  "tentacle.deep.glimmers.v1",
  "tentacle.deep.gacha.v3",
  "tentacle.deep.gacha.v2",
  "tentacle.deep.gacha.v1",
  "tentacle.deep.look.v1",
]);

/** The buckets a sign-out keeps while a library hold is set: everything the shelf
 *  document carries (library/shelf/shelfLocal), the sync's own bookkeeping, and the
 *  scans set aside because the account never took their bytes (state/useImports). */
export const LIBRARY_BASES = new Set([
  "tentacle.library.folders",
  "tentacle.library.titles",
  "tentacle.generatedSheets",
  "tentacle.generatedSheets.graves",
  "tentacle.generatedSheets.seeded",
  "tentacle.library.shelf.v1",
  "tentacle.imports.held",
]);

/** Every localStorage key that holds account-personal data. A store that adds
 *  a personal bucket must list its key here (adoption, absorption, and the
 *  anon clear-out iterate this list) AND register a ScopedStore adapter. */
export const SCOPED_BASES = [
  "tentacle.history.v1",
  "tentacle.history.sheets.v1",
  "tentacle.gamify.v1",
  // A signed-out bucket claimed into this account before its backup had landed, waiting
  // to be added to it. Only ever written under an account's scope; listed so a sign-out
  // purges it with the rest (or holds it with the practice) and a rename moves it.
  "tentacle.gamify.pending.v1",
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
  // Which notifications the player wants. Device-global, these followed a shared
  // iPad to the next student: they inherited the switches — and with `community`
  // off, useUnreadPoll never registered their device for push at all, so their
  // homework and announcements silently stopped arriving.
  "tentacle.notifications",
  // assignment id → the local library import of the teacher's PDF part (see
  // classroom/classParts). Assignment ids are global, so unscoped this handed the
  // next student on a shared device the previous one's copy, annotations included.
  "tentacle.classparts.v1",
  // class id → when this account last opened it (classroom/classSeen), which is
  // what the class card's "new" count measures from. Per-student by definition.
  "tentacle.classseen.v1",
  // The class ids this account's list last held (classroom/knownClasses), which is
  // how a class you were removed from between sessions is noticed and its cached
  // roster and feedback dropped. Class ids are global — same reasoning as above.
  "tentacle.classknown.v1",
  // Which class board the Friends tab shows (one class, or all) — a preference of
  // the student, not the device.
  "tentacle.friendsclass.v1",
  // The Deep skin's ceremony ledger (adoption date, collected honors, one-time
  // story beats) — personal progress, so it must not leak across accounts.
  "tentacle.deep.v1",
  // …and its honors store (clean-take awards observed durably, since the runs
  // list is a capped cache). Same reasoning.
  "tentacle.deep.awards.v1",
  "tentacle.deep.glimmers.v1",
  // The Hatchery's collection, which is also its star ledger. Personal data
  // under the sign-out contract: a signed-out account must leave no bucket a
  // recycled username could inherit on a shared device.
  "tentacle.deep.gacha.v3",
  "tentacle.deep.gacha.v2",
  // …and the pre-release bucket it replaces, kept here for one release so any
  // left on a tester's device is purged, moved on rename and adopted on first
  // run. v1 registered a ScopedStore and was never listed, which broke all four
  // of those at once — the same bug the tentacle.lessons.v1 note above records.
  "tentacle.deep.gacha.v1",
  // How this player dressed Inky. It was a bare global key while the look was
  // considered a device preference, so a shared device showed everyone the same
  // customised Inky; now that it syncs with the account it must be scoped like
  // the rest of their data.
  "tentacle.deep.look.v1",
  // How the player's library is organised — folders, what is filed where, the order
  // they dragged each shelf into, and the names they typed over the catalogue's. These
  // were bare global keys while they never left the device; now that the shelf sync
  // uploads them (library/shelf/), a shared device must not hand one player's library
  // to the next. Everything here is in the account's shelf document — once the server
  // has taken it. Sign-out uploads first, and what it could not upload is held
  // (LIBRARY_HOLD_KEY) rather than purged, because until then this device holds the
  // only copy.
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
  // Scans a sign-out set aside because the account had not taken their bytes
  // (state/useImports HELD_KEY). The import list itself is device-global; these rows
  // wait under the account's name and rejoin the list when it signs back in.
  "tentacle.imports.held",
  // Where a beginner is on the foundation ladder (practice/useFoundation.ts), and
  // the scale set-ups they starred plus the last one they used (scales/setups.ts).
  // These were bare global keys, so on a shared iPad a first-week beginner's rung
  // replaced a three-year player's "Scales & arpeggios" row, seeded the Fundamentals
  // suggestion, and opened the Tuner in the guided layout. The anonymous bucket keeps
  // the "survives signing out" property the ladder was written for.
  "tentacle.foundation.v1",
  "tentacle.scaleFavorites",
  "tentacle.scaleLast",
  // The daily minutes goal (practice/dailyTarget.ts). It was written through
  // scopedKey but never listed here, so it survived sign-out AND account deletion
  // on a shared device — and a rename orphaned it, silently reverting the goal to
  // the twenty-minute default with no way left to erase the old row. No ScopedStore:
  // the value only ever lives in localStorage.
  "tentacle.practice.dailyTargetMin",
  // The support note's ledger (ui/supportNote): how many sessions this account has
  // finished, when it was last shown the note and when it read it. Low-sensitivity,
  // but the key NAMES the account that used the device, which is the whole point of
  // the purge.
  "tentacle.support.v1",
  // Which run Inky last celebrated on the Deep home (skins/SkinHome), so he doesn't
  // cheer the same take twice. Same reasoning as the ledger above.
  "tentacle.deep.cheered",
  // How strictly this PLAYER is graded, and what they play. Device settings until
  // now, which on a shared iPad graded the next student against the previous one's
  // bands and handed a cellist violin drills — onboarding is a device flag, so they
  // are never re-asked (see state/useSkillLevel, state/useInstrument).
  "tentacle.skillLevel",
  "tentacle.instrument",
  // Whether this player has been asked what they are working toward
  // (onboarding/intent). Device-global, one student answering or skipping settled
  // it for every account that used the iPad afterwards — and the ask is the only
  // thing that ever offers to create the milestone the plan, the countdown and the
  // quiet lesson night all hang off.
  "tentacle.intent.asked.v1",
] as const;

/** The slice of the Storage API we use (injectable for tests). */
export type ScopedStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What the anonymous bucket holds that a signing-in account could claim —
 *  totalled across every store, in the terms the prompt asks in. */
export interface AnonClaim {
  /** Whole minutes of practice accrued on this device while signed out. */
  minutes: number;
  /** Recorded takes graded while signed out. */
  takes: number;
  /** Scores written on — fingerings, bowings, a teacher's corrections — while signed
   *  out (library/annot). They are a student's work as much as their practice is, and
   *  a bucket holding nothing else used to absorb without a word. */
  marked: number;
  /** Scans imported onto the device while signed out, with the practice audio and
   *  bookmarks that hang off them. Their keys are content hashes rather than scopes
   *  (library/purgeLibrary.ts), so they are not moved by a claim — but they ARE handed
   *  to whoever signs in, and uploaded to that account's shelf, so the question has to
   *  name them. */
  scans: number;
}

/** What each personal-data store plugs into the scope manager. */
export interface ScopedStore {
  /** Re-read persisted state for the (new) active scope into the live store. */
  reload(): void;
  /** Merge the anonymous bucket into the freshly-reloaded account state and
   *  persist the result. `readAnon` returns the anonymous scope's raw value
   *  for a base key. Called once per anon→account sign-in, after reload() and
   *  before the anonymous keys are cleared. */
  absorbAnon(readAnon: (base: string) => string | null): void;
  /** Summarise this store's anonymous bucket so the claim prompt can say what is
   *  being claimed. Optional: a store with nothing to show returns null and does
   *  not, on its own, make the app stop and ask — but it still absorbs along with
   *  everything else when the claim is kept. */
  anonClaim?(readAnon: (base: string) => string | null): Partial<AnonClaim> | null;
  /** Drop this store's anonymous bucket WITHOUT merging it (the player said the
   *  signed-out practice was not theirs). Only a store holding a durable copy
   *  outside localStorage needs this: the raw keys are cleared for every store,
   *  but a Filesystem/IndexedDB twin survives that and would rehydrate later.
   *  The scope has ALREADY switched to the account when this runs, so a store
   *  must erase the anonymous owner ("") explicitly rather than "the active one". */
  discardAnon?(): void;
  /** Erase this store's durable copy of one account's data (the sign-out purge).
   *  Same reason discardAnon exists: clearAccount() deletes the account's raw
   *  localStorage keys, and an IndexedDB/Filesystem twin outlives that — so a
   *  signed-out account's takes would still be there for the next person, and
   *  would rehydrate on re-login. `username` is passed because the active scope
   *  is already anonymous by the time this runs. `keepPractice` is the hold
   *  (PRACTICE_HOLD_KEY): a store holding practice the server never received must
   *  leave it in place under that account's name. */
  clearAccount?(username: string, keepPractice: boolean): void;
  /** Follow a username change for durable data keyed by the owner NAME outside
   *  localStorage. Without it a rename orphans that data under the old name:
   *  invisible to the app, and missed by both the sign-out purge and account
   *  deletion — i.e. unerasable. */
  rename?(from: string, to: string): void;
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
  /** A claim awaiting the player's keep/discard answer, or null. While one is
   *  pending, absorption is held and the anonymous keys are left intact. */
  pendingClaim(): AnonClaim | null;
  /** Recompute a claim a previous launch never got an answer to. Deferred because
   *  the manager is built at module load, before any store has registered; the
   *  prompt calls this once on mount. No-op when nothing is outstanding. */
  refreshClaim(): void;
  /** Answer the pending claim. `keep` merges the anonymous bucket into the
   *  account, otherwise it is dropped. Either way the bucket is cleared, so the
   *  question is asked exactly once. */
  resolveClaim(keep: boolean): void;
  /** Subscribe to pendingClaim() changes. Returns an unsubscribe. */
  onClaimChange(fn: () => void): () => void;
  /** Erase an account's on-device buckets (called on sign-out). The server
   *  backup (usePracticeSync) restores real data on the next sign-in, so this
   *  loses nothing — while ensuring a signed-out account leaves no cached bucket
   *  a recycled username could inherit on a shared device. No-op for null/empty.
   *  Honours holdPractice(): the practice buckets of an account whose last upload
   *  did not land stay, under that account's own scope. */
  clearAccount(username: string | null): void;
  /** The sign-out could not upload this account's practice: keep it for the next
   *  sign-in as this account. `owner` is the registration the hold is for (see
   *  PRACTICE_HOLD_KEY). */
  holdPractice(username: string, owner: string): void;
  /** The practice has reached the server; the next sign-out may purge. */
  releasePractice(username: string | null): void;
  practiceHeld(username: string | null): boolean;
  /** The sign-out could not upload this account's library shelf: keep it for the next
   *  sign-in as this account. */
  holdLibrary(username: string, owner: string): void;
  /** The shelf has reached the server; the next sign-out may purge. */
  releaseLibrary(username: string | null): void;
  libraryHeld(username: string | null): boolean;
  /** About to sign in as `username`, registered at `owner`: buckets held under this
   *  name for a DIFFERENT registration are a stranger's, and are purged before the
   *  scope switches rather than adopted. Call before switchTo(). */
  settleHold(username: string, owner: string): void;
}

/** The suffix that turns a base key into one account's key. Exported for the stores
 *  whose keys are a FAMILY (one per document) rather than a single base — they cannot
 *  sit in SCOPED_BASES, so they build their own scoped keys and register hooks instead
 *  (library/annot/markScope.ts). */
export const scopeSuffix = (username: string): string => `::u:${encodeURIComponent(username)}`;
const suffixFor = scopeSuffix;

export function createScopeManager(storage: ScopedStorage | null): ScopeManager {
  const stores: ScopedStore[] = [];
  /** The unanswered keep/discard question, once computed. */
  let claim: AnonClaim | null = null;
  /** A claim is outstanding but not yet computed — set at startup from CLAIM_KEY,
   *  cleared by the first refreshClaim() (stores register after we are built). */
  let unresolved = false;
  const listeners = new Set<() => void>();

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
  /** Who a hold under `username` is for, or null when nothing is held (see PRACTICE_HOLD_KEY). */
  const heldBy = (key: string, username: string): string | null => get(key + suffixFor(username)) || null;
  /** A hold for anyone but `owner` — a previous registration of the name. */
  const heldByAnother = (key: string, username: string, owner: string): boolean => {
    const holder = heldBy(key, username);
    return holder !== null && holder !== "1" && holder !== owner;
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
    // A claim this account was asked about but never answered — the app was
    // killed with the prompt up. The anonymous keys are still here (absorption
    // never ran), so the question can be put again; recomputing it waits for
    // refreshClaim(), since no store has registered at module-load time.
    unresolved = owner !== null && get(CLAIM_KEY) === owner;
  }

  const scopedKey = (base: string): string => (owner ? base + suffixFor(owner) : base);

  const notify = (): void => {
    for (const fn of listeners) fn();
  };

  /** Merge the anonymous bucket into the account, then clear it. */
  const absorbNow = (): void => {
    for (const s of stores) s.absorbAnon(get);
    for (const base of SCOPED_BASES) del(base);
  };

  /** Drop the anonymous bucket unmerged, including any durable copy a store keeps
   *  outside localStorage — deleting the raw keys alone would leave that to
   *  rehydrate the very data the player just disowned. */
  const discardNow = (): void => {
    for (const s of stores) s.discardAnon?.();
    for (const base of SCOPED_BASES) del(base);
  };

  /** What the anonymous bucket holds, in the terms the prompt asks in. Null when
   *  there is nothing worth stopping to ask about, which is the common case on a
   *  personal phone (sign in at the Welcome screen, bucket empty). */
  const readClaim = (): AnonClaim | null => {
    const total: AnonClaim = { minutes: 0, takes: 0, marked: 0, scans: 0 };
    for (const s of stores) {
      const part = s.anonClaim?.(get);
      if (!part) continue;
      total.minutes += part.minutes ?? 0;
      total.takes += part.takes ?? 0;
      total.marked += part.marked ?? 0;
      total.scans += part.scans ?? 0;
    }
    return total.minutes || total.takes || total.marked || total.scans ? total : null;
  };

  const dropClaim = (): void => {
    claim = null;
    unresolved = false;
    del(CLAIM_KEY);
  };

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
        // Whose is it? On a personal phone, this account's. On a shared device it
        // can be the last four people who picked it up — so when there is real
        // practice in there, hold the merge and ask rather than assume.
        const found = readClaim();
        if (found) {
          claim = found;
          set(CLAIM_KEY, next as string);
          notify();
          return; // the anonymous keys stay put until resolveClaim()
        }
        absorbNow();
      } else if (claim !== null || unresolved) {
        // Signing out (or straight into another account) with the question still
        // open: the bucket goes back to being anonymous device data, which is
        // exactly what it is, so the question simply lapses. Nothing is deleted —
        // the next sign-in on this device will ask again.
        dropClaim();
        notify();
      }
    },
    rename: (from, to) => {
      if (!from || !to || from === to) return;
      for (const base of SCOPED_BASES) move(base + suffixFor(from), base + suffixFor(to));
      // The holds go with the buckets they protect; stranded under the old name they
      // would let the very next sign-out purge what they were set to keep.
      move(PRACTICE_HOLD_KEY + suffixFor(from), PRACTICE_HOLD_KEY + suffixFor(to));
      move(LIBRARY_HOLD_KEY + suffixFor(from), LIBRARY_HOLD_KEY + suffixFor(to));
      // Durable stores key their rows by the owner NAME, not by a localStorage key,
      // so moving the keys above is only half the move. A store that skips this
      // strands its rows under the old name: the practice archive past the display
      // cap goes invisible AND unerasable (clear/delete both scope to the new name).
      for (const s of stores) s.rename?.(from, to);
      if (owner === from) {
        // Same person, same data (already in memory) — just track the new keys.
        owner = to;
        set(SCOPE_KEY, to);
      }
    },
    clearAccount: (username) => {
      if (!username) return;
      const keep = heldBy(PRACTICE_HOLD_KEY, username) !== null;
      const keepShelf = heldBy(LIBRARY_HOLD_KEY, username) !== null;
      for (const base of SCOPED_BASES) {
        if (keep && PRACTICE_BASES.has(base)) continue;
        if (keepShelf && LIBRARY_BASES.has(base)) continue;
        del(base + suffixFor(username));
      }
      // …and the copies that outlive localStorage. The point of the purge is that a
      // signed-out account leaves nothing on a shared device; an IndexedDB archive
      // or a cache folder that survives it defeats that entirely, and rehydrates the
      // moment the same username signs back in. Under a hold that rehydration is
      // the point: the takes wait, under this name only, for this name to return.
      for (const s of stores) s.clearAccount?.(username, keep);
    },
    holdPractice: (username, owner) => {
      if (username) set(PRACTICE_HOLD_KEY + suffixFor(username), owner || "1");
    },
    releasePractice: (username) => {
      if (username) del(PRACTICE_HOLD_KEY + suffixFor(username));
    },
    practiceHeld: (username) => !!username && heldBy(PRACTICE_HOLD_KEY, username) !== null,
    holdLibrary: (username, owner) => {
      if (username) set(LIBRARY_HOLD_KEY + suffixFor(username), owner || "1");
    },
    releaseLibrary: (username) => {
      if (username) del(LIBRARY_HOLD_KEY + suffixFor(username));
    },
    libraryHeld: (username) => !!username && heldBy(LIBRARY_HOLD_KEY, username) !== null,
    settleHold: (username, owner) => {
      const practice = heldByAnother(PRACTICE_HOLD_KEY, username, owner);
      const library = heldByAnother(LIBRARY_HOLD_KEY, username, owner);
      if (!practice && !library) return;
      // Either hold names another registration, and the buckets are one account's:
      // whatever is under this name is theirs, held or not, and none of it is adopted.
      del(PRACTICE_HOLD_KEY + suffixFor(username));
      del(LIBRARY_HOLD_KEY + suffixFor(username));
      for (const base of SCOPED_BASES) del(base + suffixFor(username));
      for (const s of stores) s.clearAccount?.(username, false);
    },
    pendingClaim: () => claim,
    refreshClaim: () => {
      if (!unresolved) return;
      unresolved = false;
      claim = readClaim();
      // The bucket emptied out under us (a store cleared it for its own reasons):
      // there is nothing left to claim, so retire the marker rather than re-ask — and
      // settle the sign-in the way switchTo does when there is nothing to ask, by
      // absorbing. A store that holds something back until the question is answered
      // (the imports store keeps the account's own parked scans out of the pile) is
      // waiting on this call; skipped, it would keep them until the next sign-in.
      if (claim === null) {
        del(CLAIM_KEY);
        absorbNow();
      }
      notify();
    },
    resolveClaim: (keep) => {
      if (claim === null && !unresolved) return;
      dropClaim();
      if (keep) absorbNow();
      else discardNow();
      notify();
    },
    onClaimChange: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

/** The app-wide manager. In environments without storage (tests, disabled
 *  localStorage) it degrades gracefully: keys are unscoped and switching scope
 *  just reloads the stores (which are in-memory there anyway). */
export const accountScope: ScopeManager = createScopeManager(detectStorage());

/** Shorthand for the common call — the active scope's key for a base key. */
export const scopedKey = (base: string): string => accountScope.scopedKey(base);
