/**
 * Warm the offline caches for the signed-in player's saved repertoire, so those
 * pieces can be rendered and live-graded with no connection — "ready from the
 * start", not only after the player happens to open each one online first.
 *
 * Live grading runs entirely on-device (see live/useLiveScore); the only things a
 * live take needs from the server are the note TIMELINE and the MusicXML for the
 * notation. Both have durable caches (state/scoreCache + omr/xmlStore); this hook
 * fills them ahead of time for every repertoire piece while the connection is good,
 * using the exact same cache keys the live path will later read.
 *
 * Best-effort and quiet: it runs in the background, skips pieces already cached,
 * walks them one at a time so it never floods the link, and swallows every error
 * (offline, server down, a single bad piece) without surfacing anything.
 */
import { useEffect, useRef } from "react";
import { api, timelineKey } from "../api/client.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { hasPersistedTimeline } from "./scoreCache.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";

/** Backstop on how many pieces to warm in one pass — repertoires are small, but a
 *  score's MusicXML can be multi-MB, so don't pull an unbounded amount in the
 *  background. The rest still cache lazily the first time they're opened online. */
const MAX_PREFETCH = 40;

/** Are we plausibly online? `navigator.onLine === false` is a reliable "no"; we
 *  treat unknown/true as "try" and let the fetch fail quietly if it's wrong. */
function maybeOnline(): boolean {
  try {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  } catch {
    return true;
  }
}

/** Only MusicXML-backed pieces are renderable/playable here; PDF scans (imported
 *  `pdf`) and PDF-only `external` links can't be rendered on a staff or cached for
 *  offline play. */
export function playableRepertoire(items: RepertoireItem[]): RepertoireItem[] {
  return items.filter(
    (it) => it.kind !== "external" && it.kind !== "pdf" && Boolean(it.musicxml_url),
  );
}

/** Pull a piece's timeline + MusicXML into the durable caches if not already
 *  there. Keys match the live path exactly (timelineKey + the absolute XML URL the
 *  ScoreView fetches), so a later offline open is a cache hit. */
async function warmItem(item: RepertoireItem): Promise<void> {
  const target = { source: item.source, id: item.ext_id };
  // Timeline (small JSON) — api.getTimeline persists it via the durable tier, so
  // fetching it once on a good connection is enough to make it available offline.
  try {
    if (!(await hasPersistedTimeline(timelineKey(target)))) {
      await api.getTimeline(target);
    }
  } catch {
    /* server down / offline / unplayable — leave it to lazy-load later */
  }
  // MusicXML (can be large) — persist under the same absolute URL ScoreView uses.
  // libraryMusicXmlUrl handles the CDN case: musicxml_url is now an absolute
  // https:// URL in prod, so DON'T re-prefix apiBaseUrl (that broke the cache key).
  try {
    const url = api.libraryMusicXmlUrl(item);
    if ((await readPersistedXml(url)) == null) {
      const res = await fetch(url);
      if (res.ok) await writePersistedXml(url, await res.text());
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Background hook: when a signed-in player has a repertoire and we're online,
 * warm the offline caches for it once per session (re-running only when the
 * repertoire actually changes). Mount once at the app root.
 */
export function usePrefetchRepertoire(): void {
  // Subscribe to the USERNAME, not the whole user object: any profile write (e.g. the
  // per-minute practice-total sync) hands back a new Profile, which re-ran this effect
  // and re-fetched the repertoire — once a minute, all session long.
  const username = useCommunityAuth((s) => s.user?.username ?? null);
  // The token changes only on sign-in/out, so subscribing to it costs no extra runs;
  // the read is sign-in-only on the server and would 401 without it.
  const token = useCommunityAuth((s) => s.token);
  // Signature of the last repertoire we warmed, so a tab switch / re-render doesn't
  // re-walk it; changes only when the username or the set of saved pieces changes.
  const doneSigRef = useRef<string | null>(null);

  useEffect(() => {
    if (!username || !token || !maybeOnline()) return;
    let cancelled = false;

    void (async () => {
      let items: RepertoireItem[];
      try {
        items = (await community.repertoire(username, token)).repertoire;
      } catch {
        return; // offline / server down — nothing to warm
      }
      if (cancelled) return;
      const playable = playableRepertoire(items).slice(0, MAX_PREFETCH);
      const sig = `${username}:${playable.map((p) => p.id).join(",")}`;
      if (doneSigRef.current === sig) return; // already warmed this exact set
      // One piece at a time: a background warm must not crowd out foreground fetches.
      for (const item of playable) {
        if (cancelled || !maybeOnline()) return;
        await warmItem(item);
      }
      if (!cancelled) doneSigRef.current = sig;
    })();

    return () => {
      cancelled = true;
    };
  }, [username, token]);
}
