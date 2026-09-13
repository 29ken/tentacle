/**
 * Thin client for the FastAPI backend.
 *
 * The backend handles the heavy, off-device work (audio analysis + library) and
 * serves each piece's note timeline (parsed from MusicXML server-side). The live
 * tuner, pitch detection, metronome, practice drills, and real-time intonation
 * grading all run on-device — a fetched timeline is cached (state/scoreCache.ts)
 * so a piece replays and grades OFFLINE after its first fetch. What DOES go through
 * here: /analyze (the deep post-take report), audio comparison, the library,
 * and the one-time note-timeline fetch. See docs/ARCHITECTURE.md → Commercial /
 * Backend Architecture.
 */

import { loadSkillLevel } from "../state/useSkillLevel.ts";
import { loadInstrument } from "../state/useInstrument.ts";
import { readPersistedTimeline, writePersistedTimeline } from "../state/scoreCache.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { getToken } from "../state/secureToken.ts";

// The app talks to the production cloud API unless a build points it elsewhere —
// no localhost fallback. A self-hosted build sets VITE_API_BASE_URL (see
// apps/app/.env.example). Routes are versioned under /v1 (server keeps the bare
// paths one cycle w/ a Deprecation header), so a build-time or Settings override
// should include /v1 too.
const BUILD_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "").trim();
const DEFAULT_BASE_URL = BUILD_BASE_URL
  ? BUILD_BASE_URL.replace(/\/$/, "")
  : "https://api.jointentacle.com/v1";

/** Settings can still point the app at a different server at runtime (persisted;
 *  essential on a phone, and the escape hatch for local dev). Empty = the default above. */
const BASE_URL_KEY = "tentacle.apiBase";

export function apiBaseUrl(): string {
  try {
    const v = localStorage.getItem(BASE_URL_KEY)?.trim();
    // Check the allowlist HERE, not only where Settings writes it. The write-path
    // check arrived later than the setting did, so a base URL someone was talked
    // into pasting into an older build is still sitting in storage, and every
    // request — bearer token, password, lesson audio, scanned parts — would keep
    // going to it after the app updated. Validating on read is what actually
    // retires those, and it costs one URL parse per call.
    if (v && isAllowedApiBase(v)) return v.replace(/\/$/, "");
    // Drop it rather than leaving a value that is read and ignored on every call,
    // which would also make Settings show a server the app is not talking to.
    if (v) localStorage.removeItem(BASE_URL_KEY);
  } catch {
    /* storage unavailable (Node/private mode) — use the default */
  }
  return DEFAULT_BASE_URL;
}

/** Persist a server override (null/empty = back to the build default).
 *
 *  Refuses anything off the allowlist: this is exported, so the Settings screen is
 *  not the only caller that could ever reach it, and the guard belongs with the
 *  store rather than with one of its users. */
export function setApiBaseUrl(url: string | null): void {
  try {
    const v = url?.trim();
    if (v && isAllowedApiBase(v)) localStorage.setItem(BASE_URL_KEY, v.replace(/\/$/, ""));
    else if (!v) localStorage.removeItem(BASE_URL_KEY);
  } catch {
    /* ignore */
  }
}

export function defaultApiBaseUrl(): string {
  return DEFAULT_BASE_URL;
}

/** A dotted-quad IPv4 literal, and nothing else. */
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Hosts that are local-dev, not "credentials over the open internet": loopback,
 *  mDNS (*.local), RFC1918 private ranges, link-local, and Tailscale's CGNAT range.
 *
 *  The private-range tests apply ONLY to an IPv4 literal. They used to be prefix
 *  matches against the raw hostname, so a registerable DOMAIN starting with those
 *  digits — `10.example.com`, `192.168.example.com` — read as LAN and turned this
 *  guard off. That is precisely the case it exists to catch: a base URL someone
 *  was talked into pasting into Settings. A name is never a private address, so
 *  anything that is not a dotted quad falls through. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h === "::1") return true;
  if (h.endsWith(".local") || h.endsWith(".localhost")) return true;

  const m = IPV4.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return (
    a === 127 || // loopback — all of 127/8, not just 127.0.0.1
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127) // Tailscale CGNAT
  );
}

/** The app's own domain. `api.` today, but match the apex and every subdomain so
 *  a staging host stays reachable without another release. */
const API_DOMAIN = "jointentacle.com";

/** Hosts the Settings override is allowed to point at: our own domain, and the
 *  local-dev set above.
 *
 *  Anything else is refused. The Practice server row is reachable from Home
 *  WITHOUT signing in, and the override is device-global and outlives sign-out —
 *  so a host typed here by one person on a shared iPad would collect the NEXT
 *  person's sign-in (their password, or a Firebase ID token good for an hour
 *  against the real backend) and everything the resulting session uploads. The
 *  cleartext guard below only refuses http:// to a remote host; https:// to an
 *  attacker's host was accepted, which is what this closes. */
export function isAllowedApiBase(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase();
  return h === API_DOMAIN || h.endsWith(`.${API_DOMAIN}`) || isLocalHost(h);
}

/** True iff `url` would send a bearer token in the clear: an http:// base to a
 *  NON-local host. localhost/LAN/Tailscale stay exempt so on-device dev keeps working. */
export function isCleartextBase(url: string = apiBaseUrl()): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "http:" && !isLocalHost(u.hostname);
}

let warnedCleartext = false;
/**
 * Don't send credentials over an unencrypted connection to a remote host — a
 * bearer token, a password (the sign-in POSTs carry no token yet), lesson audio,
 * a scanned PDF. Hard-refuses in a production build, warns once in dev; a local
 * http base (loopback / LAN / Tailscale) is exempt so on-device dev keeps working.
 * Enforced at the boundary — `authToken()` below, and every tokenless credential
 * POST — so no API module can forget it. (Shipped builds also have iOS ATS /
 * Android cleartext policy refusing the request; this is the app's own line.)
 */
export function guardCleartext(): void {
  if (!isCleartextBase()) return;
  if (import.meta.env.PROD) {
    throw new Error(
      "Refusing to send your sign-in over an unencrypted (http) connection \u2014 set an https server address in Settings.",
    );
  }
  if (!warnedCleartext) {
    warnedCleartext = true;
    console.warn(
      "[tentacle] Sending credentials over cleartext http to a non-local host; use https for a remote server.",
    );
  }
}

/**
 * The session token to put on an authenticated request, or null when signed out.
 * THE way an API module gets a token to send: it runs the cleartext guard, so a
 * module that reads secure storage directly can't ship the token in the clear.
 */
export async function authToken(): Promise<string | null> {
  const token = await getToken();
  if (token != null) guardCleartext();
  return token;
}

// Consecutive fetch rejections. A single one is often a transient blip (a DNS
// hiccup, one aborted request, a slow POST timing out), not a real disconnect —
// so we only flip the whole app "offline" after two in a row, avoiding a flapping
// OfflineBar. Any success resets it.
let consecutiveFailures = 0;

/**
 * How long a request may hang before the app gives up on it.
 *
 * The app is offline-tolerant only because fetch REJECTS when the server can't be
 * reached: that rejection is what increments consecutiveFailures, raises the
 * OfflineBar and lets a caller show an error. A captive portal (school, hotel) does
 * not reject — it accepts the connection and never answers — so without a deadline
 * of our own nothing settles until the platform's network timeout does, and the app
 * spends that time claiming to be online with a spinner up. useConnectivityWatchdog
 * cannot rescue it either: it only probes WHILE already offline, which a hung
 * request never makes us. Its own /health probe has carried a deadline for exactly
 * this reason ("a probe that never settles must not pin a socket open"); the API
 * clients simply never got one.
 */
export const REQUEST_TIMEOUT_MS = 20_000;
/** Uploads get their own ceiling: an /analyze POST carries a whole take over school
 *  Wi-Fi and then waits on the server's DSP, which is minutes of honest work rather
 *  than a stall. Still bounded — the point is that nothing waits FOREVER. */
export const UPLOAD_TIMEOUT_MS = 180_000;

/** A signal that aborts after `ms`, plus the cancel that stops its timer.
 *  Written on an AbortController rather than AbortSignal.timeout so the deadline
 *  runs on a timer a test can drive, and so older WebViews are not a question. */
export function requestDeadline(ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const id = setTimeout(
    () => ctrl.abort(new DOMException("The practice server did not answer in time.", "TimeoutError")),
    ms,
  );
  return { signal: ctrl.signal, cancel: () => clearTimeout(id) };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // A caller that brought its own signal is already in charge of when this stops
  // (the stale-search cancellations); everything else gets the default deadline.
  // A multipart body is an upload, so it gets the long one — no per-call plumbing.
  const deadline = init?.signal
    ? null
    : requestDeadline(init?.body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(
      `${apiBaseUrl()}${path}`,
      deadline ? { ...init, signal: deadline.signal } : init,
    );
    consecutiveFailures = 0;
    useConnectivity.getState().setOnline(true); // the server answered — we're online
  } catch (e) {
    // Deliberate aborts (stale searches) must pass through untranslated. A deadline
    // aborts with a TimeoutError instead, so it falls through to the branch below
    // on purpose: a server that never answered is a server we can't reach, and it
    // has to count towards the offline debounce like any other failure to reach it.
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    // fetch rejects with an opaque TypeError when the server is unreachable — flag
    // offline (the OfflineBar shows) so every section can degrade gracefully, but
    // only once a second request also fails, so one blip doesn't flash the banner.
    if (++consecutiveFailures >= 2) useConnectivity.getState().setOnline(false);
    throw new Error(
      "Can't reach the practice server. Check that it's running, and the server address in Settings.",
    );
  } finally {
    // The deadline covers reaching the server, not reading its answer: once the
    // headers are here the server is demonstrably answering, and a body still
    // arriving is not the stall this guards against.
    deadline?.cancel();
  }
  if (!res.ok) {
    throw new Error(apiErrorMessage(res.status, res.statusText, await res.text().catch(() => "")));
  }
  return res.json() as Promise<T>;
}

/**
 * The one line an API failure is reported as. Prefers the server's structured
 * `detail`; never shows a multi-KB traceback. Pure, so the shapes are testable.
 *
 * `detail` is a string for a raised HTTPException, but FastAPI's own 422 for a
 * request that failed validation carries an ARRAY of `{loc, msg}` — and reading
 * it as a string rendered "API 422 Unprocessable Entity: [object Object]", which
 * tells the player nothing about the field the server refused (a click tempo
 * out of range, a tuning pitch it does not accept). Those are spelled out per
 * field instead; any other non-string shape falls back to the raw body.
 */
export function apiErrorMessage(status: number, statusText: string, body: string): string {
  let detail = body;
  try {
    const parsed = (JSON.parse(body) as { detail?: unknown }).detail;
    if (typeof parsed === "string") detail = parsed;
    else if (Array.isArray(parsed)) {
      const fields = parsed
        .map((e: unknown) => {
          if (!e || typeof e !== "object") return null;
          const { loc, msg } = e as { loc?: unknown; msg?: unknown };
          if (typeof msg !== "string") return null;
          // loc leads with where the value came from ("body", "query"); the field is the rest.
          const field = Array.isArray(loc) ? loc.slice(1).filter((p) => typeof p === "string").join(".") : "";
          return field ? `${field}: ${msg}` : msg;
        })
        .filter((s): s is string => s !== null);
      if (fields.length) detail = fields.join("; ");
    }
  } catch {
    /* not JSON */
  }
  if (detail.length > 300) detail = `${detail.slice(0, 300)}…`;
  return `API ${status} ${statusText}${detail ? `: ${detail}` : ""}`;
}

/**
 * Session cache for note timelines. PlayAlong, the Listen preview, and measure
 * drills all fetch the same `/notes` payload for the same piece (the server
 * parses a whole score per request); cache the in-flight promise, LRU-bounded.
 * Failed fetches are evicted so a retry can succeed.
 */
const timelineCache = new Map<string, Promise<ScoreTimeline>>();
const TIMELINE_CACHE_MAX = 20;

/** `?part=N` for a chosen instrument part, `?ornaments=true` to spell trills out. */
function notesQuery(part?: number, ornaments?: boolean): string {
  const q = new URLSearchParams();
  if (part != null) q.set("part", String(part));
  if (ornaments) q.set("ornaments", "true");
  const s = q.toString();
  return s ? `?${s}` : "";
}

/**
 * Stable per-piece cache key (in-memory + durable tiers share it). A piece's
 * timeline never changes for a given part, so the same key identifies it across
 * the session cache, the durable Cache Storage tier, and the repertoire prefetch.
 *
 * `ornaments` is part of the key: the realized stream has MORE notes than the graded
 * one, so the two must never share a cache entry.
 */
export function timelineKey(target: AnalyzeTarget, part?: number, ornaments?: boolean): string {
  const base = typeof target === "string" ? `builtin:${target}` : `${target.source}:${target.id}`;
  return `${base}:${part ?? ""}${ornaments ? ":orn" : ""}`;
}

/**
 * Resolve a piece's timeline, cache-first across three tiers:
 *  1. the in-memory session map (this run),
 *  2. the durable Cache Storage tier (survives restarts — lets a piece practised
 *     before be played live OFFLINE), then
 *  3. the network, persisting the result for next time.
 *
 * Mirrors omr/xmlStore's cache-first MusicXML load: a timeline is a deterministic
 * parse of a fixed score, so once on disk it's safe to serve without re-hitting
 * the server. The whole point is that the live grader (which runs on-device) can
 * start without a connection once the piece has been seen once.
 */
function cachedTimeline(key: string, fetcher: () => Promise<ScoreTimeline>): Promise<ScoreTimeline> {
  const hit = timelineCache.get(key);
  if (hit) {
    timelineCache.delete(key);
    timelineCache.set(key, hit); // refresh recency (Map keeps insertion order)
    return hit;
  }
  const pending = (async () => {
    const persisted = await readPersistedTimeline(key);
    if (persisted) return persisted;
    const data = await fetcher();
    void writePersistedTimeline(key, data); // persist for future (offline) launches
    return data;
  })();
  pending.catch(() => timelineCache.delete(key));
  timelineCache.set(key, pending);
  if (timelineCache.size > TIMELINE_CACHE_MAX) {
    const oldest = timelineCache.keys().next().value;
    if (oldest !== undefined) timelineCache.delete(oldest);
  }
  return pending;
}

export const api = {
  get baseUrl(): string {
    return apiBaseUrl();
  },

  /**
   * Score a recording. `target` is either a built-in piece id (string) or a
   * library reference `{ source, id }` (e.g. a PDMX score).
   */
  analyze(
    audio: File,
    target: AnalyzeTarget,
    tuningA = 440,
    expressive = false,
    autoTempo = false,
    leadMs?: number,
    gradedNotes?: number,
    clickBpm?: number,
  ): Promise<PerformanceReport> {
    const form = new FormData();
    form.append("audio", audio);
    if (typeof target === "string") {
      form.append("score_id", target);
    } else {
      form.append("library_source", target.source);
      form.append("library_id", target.id);
    }
    form.append("tuning_a", String(tuningA));
    if (expressive) form.append("expressive", "true");
    if (autoTempo) form.append("auto_tempo", "true");
    // Lead-in (ms) to drop before grading — the live take's metronome count-in. Omit
    // for plain uploads (no count-in); the server defaults to 0 = grade as-is.
    if (leadMs && leadMs > 0) form.append("lead_ms", String(Math.round(leadMs)));
    // Notes the player reached on a partial "Stop & analyze" take — grade only those,
    // excluding the unplayed tail (so it isn't scored against the post-stop silence/
    // metronome bleed, nor counted as missing). Omit for full takes / uploads.
    if (gradedNotes && gradedNotes > 0) form.append("graded_notes", String(Math.round(gradedNotes)));
    // The metronome tempo this take was played to (live runs only). It makes the deep
    // report grade timing against the same click the on-screen score already used, so
    // the two numbers stop disagreeing. Omitted for an uploaded recording — nothing
    // was clicking, and the score's marking is often a default nobody played to.
    if (clickBpm && clickBpm > 0) form.append("click_bpm", String(clickBpm));
    // The player's chosen detector (Settings → Accuracy). Uploads can afford a
    // heavier engine than the live path; the server falls back if it's unavailable.
    // Intonation strictness (Settings → level / useSkillLevel); omitted when unset,
    // so the deep report grades at the historical 15/35 bands, like the live scorer.
    const level = loadSkillLevel();
    if (level) form.append("level", level);
    // The player's instrument (Settings/onboarding → useInstrument). Selects the
    // server's pitch-detector low-frequency config so a cello/bass low string is
    // trackable; violin/viola use the unchanged default. Always a valid id.
    form.append("instrument", loadInstrument());
    return request<PerformanceReport>("/analyze", { method: "POST", body: form });
  },

  /**
   * The note timeline + tempo for a built-in piece — feeds on-device live
   * play-along (SmartMusic-style real-time scoring), not the upload-and-grade path.
   * `part` picks an instrument part for the Listen preview (omit for the soloist).
   */
  getScoreNotes(id: string, part?: number, ornaments?: boolean): Promise<ScoreTimeline> {
    return cachedTimeline(timelineKey(id, part, ornaments), () =>
      request<ScoreTimeline>(
        `/scores/${encodeURIComponent(id)}/notes${notesQuery(part, ornaments)}`,
      ),
    );
  },

  /** The raw MusicXML of a built-in piece. This is what a `builtin:<id>`
   *  recommendation ref points at — the student model hands out refs like
   *  `builtin:minuet_g`, and opening one means fetching its score and handing the
   *  XML to the player (the same door resumePiece uses for an own-upload). */
  async getScoreMusicXml(id: string): Promise<string> {
    const res = await fetch(`${apiBaseUrl()}/scores/${encodeURIComponent(id)}/musicxml`);
    if (!res.ok) throw new Error(`couldn't load that piece (${res.status})`);
    return res.text();
  },

  /** The note timeline + tempo for a library score (PDMX etc.) — for live play-along. */
  getLibraryNotes(
    source: string,
    id: string,
    part?: number,
    ornaments?: boolean,
  ): Promise<ScoreTimeline> {
    return cachedTimeline(timelineKey({ source, id }, part, ornaments), () =>
      request<ScoreTimeline>(
        `/library/${encodeURIComponent(source)}/${encodeURIComponent(id)}/notes${notesQuery(part, ornaments)}`,
      ),
    );
  },

  /** Fetch the timeline for either a built-in id or a library reference. `part`
   *  selects an instrument part (the Listen preview's part picker); omit for the
   *  default soloist. `ornaments` spells trills/mordents/turns out into the notes
   *  they sound — for LISTENING only. Never pass it on a grading path: the player
   *  would then be expected to play every note of the ornament. */
  getTimeline(target: AnalyzeTarget, part?: number, ornaments?: boolean): Promise<ScoreTimeline> {
    return typeof target === "string"
      ? api.getScoreNotes(target, part, ornaments)
      : api.getLibraryNotes(target.source, target.id, part, ornaments);
  },

  /** Parse an uploaded MusicXML (or .mxl) into a note timeline (bring-your-own-piece).
   *  `part` selects an instrument part (multi-part own pieces — play-with-accompaniment);
   *  omit for the default soloist. Sent as a query param, which `/score/notes` reads. */
  scoreNotesFromXml(musicXml: string | File, part?: number): Promise<ScoreTimeline> {
    const form = new FormData();
    if (musicXml instanceof File) {
      form.append("score", musicXml, musicXml.name);
    } else {
      form.append("score", new Blob([musicXml], { type: "application/xml" }), "score.musicxml");
    }
    return request<ScoreTimeline>(`/score/notes${notesQuery(part)}`, { method: "POST", body: form });
  },

  /**
   * Score a recording against raw MusicXML (e.g. a generated scale) — uploads the
   * XML as the `score` so it needn't exist in the library.
   */
  analyzeWithScore(
    audio: File,
    musicXml: string | File,
    tuningA = 440,
    expressive = false,
    autoTempo = false,
    leadMs?: number,
    gradedNotes?: number,
    clickBpm?: number,
  ): Promise<PerformanceReport> {
    const form = new FormData();
    form.append("audio", audio);
    if (musicXml instanceof File) {
      form.append("score", musicXml, musicXml.name);
    } else {
      form.append("score", new Blob([musicXml], { type: "application/xml" }), "scale.musicxml");
    }
    form.append("tuning_a", String(tuningA));
    if (expressive) form.append("expressive", "true");
    if (autoTempo) form.append("auto_tempo", "true");
    if (leadMs && leadMs > 0) form.append("lead_ms", String(Math.round(leadMs)));
    // Grade only the notes reached on a partial take (see api.analyze). Omit otherwise.
    if (gradedNotes && gradedNotes > 0) form.append("graded_notes", String(Math.round(gradedNotes)));
    // The metronome tempo this take was played to (live runs only). It makes the deep
    // report grade timing against the same click the on-screen score already used, so
    // the two numbers stop disagreeing. Omitted for an uploaded recording — nothing
    // was clicking, and the score's marking is often a default nobody played to.
    if (clickBpm && clickBpm > 0) form.append("click_bpm", String(clickBpm));
    const level = loadSkillLevel();
    if (level) form.append("level", level);
    // Instrument-aware pitch detection (see api.analyze). Always a valid id.
    form.append("instrument", loadInstrument());
    return request<PerformanceReport>("/analyze", { method: "POST", body: form });
  },

  /** Search the sheet-music library across all providers (or one, via `source`). */
  searchLibrary(
    q: string,
    page = 1,
    perPage = 20,
    source?: string,
    sort: LibrarySort = "relevance",
    filters?: LibraryFilters,
    signal?: AbortSignal,
  ): Promise<LibrarySearchResponse> {
    const params = new URLSearchParams({ q, page: String(page), per_page: String(perPage), sort });
    if (source) params.set("source", source);
    if (filters?.instrument) params.set("instrument", filters.instrument);
    if (filters?.genre) params.set("genre", filters.genre);
    if (filters?.solo) params.set("solo", "true");
    if (filters?.format) params.set("format", filters.format);
    if (filters?.level) params.set("level", filters.level);
    return request<LibrarySearchResponse>(`/library/search?${params.toString()}`, { signal });
  },

  /** Every movement of a split multi-movement work, in performance order. */
  async workMovements(workUid: string, signal?: AbortSignal): Promise<LibraryScore[]> {
    const params = new URLSearchParams({ work_uid: workUid });
    const res = await request<{ work_uid: string; movements: LibraryScore[] }>(
      `/library/work-movements?${params.toString()}`,
      { signal },
    );
    return res.movements;
  },

  /** Absolute URL to a library score's MusicXML (for OSMD / download). The server
   *  emits an absolute CDN URL in prod (S3+CloudFront) and a server-relative path in
   *  local dev — use it as-is when it's already absolute. Structural param so both
   *  LibraryScore and RepertoireItem callers share this one URL rule (no drift). */
  libraryMusicXmlUrl(score: { musicxml_url: string }): string {
    const url = score.musicxml_url;
    return /^https?:\/\//.test(url) ? url : `${apiBaseUrl()}${url}`;
  },

};

/** Either a built-in score id, or a library reference. */
export type AnalyzeTarget = string | { source: string; id: string };

export interface LibraryScore {
  uid: string;
  source: string;
  ext_id: string;
  title: string;
  composer?: string | null;
  genre?: string | null;
  instrument?: string | null;
  /** true = single-part (solo) piece, false = ensemble, null = unknown. */
  is_solo?: boolean | null;
  n_notes?: number | null;
  tempo_bpm?: number | null;
  license?: string | null;
  /** "musicxml" = renderable/scoreable here; "pdf" = a scan read in-app (imported from
   *  IMSLP, view-only — never graded); "external" = links out (e.g. an IMSLP work page). */
  kind?: "musicxml" | "pdf" | "external";
  external_url?: string | null;
  musicxml_url: string;
  /** When this score is one movement of a split multi-movement work: movements of
   *  the same work share `work_uid` and order by `movement_number`. */
  work_uid?: string | null;
  movement_number?: number | null;
  /** Algorithmic difficulty (server difficulty.py): a 0-100 engine value plus a human
   *  band. Null until the piece is scored (external PDFs, or a not-yet-backfilled row). */
  difficulty?: number | null;
  difficulty_grade?: number | null;         // 1-10, calibratable to RCM/ABRSM
  difficulty_tier?: string | null;          // Beginner|Intermediate|Advanced|Professional
  difficulty_label?: string | null;         // e.g. "Late Intermediate"
  difficulty_subscores?: Record<string, number> | null;  // per-skill 0-100
  /** Where the grade came from: "algorithm" (read off the notation), "syllabus" (a
   *  published RCM/ABRSM/Suzuki grade) or "override" (set by hand). An estimate and
   *  a published grade must not read as the same claim. */
  difficulty_source?: "algorithm" | "syllabus" | "override" | null;
}

export type LibrarySort = "relevance" | "composer" | "title" | "difficulty";

/** Result format: playable MusicXML (default), external PDF links (IMSLP), or both. */
export type LibraryFormat = "musicxml" | "pdf" | "all";

/** Category filters for the library search (all optional, ANDed). */
export interface LibraryFilters {
  instrument?: string;
  genre?: string;
  solo?: boolean;
  format?: LibraryFormat;
  /** Difficulty tier ("beginner" | "intermediate" | "advanced" | "professional") —
   *  pieces the backfill hasn't rated yet are hidden while a level is picked. */
  level?: string;
}

export interface LibrarySearchResponse {
  results: LibraryScore[];
  total: number;
  page: number;
  per_page: number;
  sources: string[];
}

/** One note (or rest) from a score timeline — see the server's `ExpectedNote`. */
export interface ExpectedNote {
  index: number;
  /** Scientific note name (music21 style, e.g. "C#5", "B-4"), or "rest". */
  pitch_name: string;
  /** Ideal frequency at A4=440 (0 for a rest). */
  target_hz: number;
  /** Beats from the top of the piece. */
  beat_start: number;
  duration_beats: number;
  is_rest: boolean;
  /** All pitches of a double stop / chord, low→high (absent/empty for single notes);
   *  `pitch_name`/`target_hz` mirror the lowest one. */
  chord_names?: string[];
  /** Their ideal frequencies at A4=440, low→high. */
  chord_hzs?: number[];
  /** Expressive sharp allowance (cents) — >0 for leading/tendency tones. */
  expressive_bonus?: number;
  /** Label for the allowance, e.g. "leading tone" (when annotated). */
  expressive_role?: string;
  /** Score articulation: "staccato", "legato" (slurred/tenuto), or "" (none).
   *  The listen-only melody preview uses it to shape note length/attack. */
  articulation?: string;
  /** How loud the score marks this note (pp .15 … mf .55 … ff .85), or absent when the
   *  piece carries no dynamics. Listen-only — scoring grades pitch and timing, not volume. */
  velocity?: number | null;
}

/** One selectable instrument part of a score (the Listen preview's part picker). */
export interface ScorePart {
  /** Index into the score's parts — pass as `?part=` to fetch this part's notes. */
  index: number;
  /** Display name: the part's name/instrument, else "Part N". */
  name: string;
}

/** A piece's full note timeline + tempo (from `/scores/{id}/notes` or library `/notes`). */
export interface ScoreTimeline {
  tempo_bpm: number;
  /**
   * Mid-piece tempo changes as `[beat, bpm]` pairs in the same beat space as
   * `notes` — the bpm in force from each beat. Empty/absent = a single tempo
   * (`tempo_bpm`) throughout. The Listen preview varies its playback over these.
   */
  tempo_changes?: [number, number][];
  /** Bar length in quarter-note beats (4 for 4/4, 3 for 3/4…); for metronome accents. */
  beats_per_measure?: number;
  /** Anacrusis length in beats — the offset of the first downbeat (0 = no pickup). */
  pickup_beats?: number;
  /** Embedded work title, when present (uploaded-MusicXML path). */
  title?: string | null;
  /**
   * Performance order honoring repeats/endings, as `[start_beat, end_beat]` spans
   * in the same beat space as `notes` — play each span in order to perform the
   * repeats. Empty/absent = no repeats (play the notes straight through).
   */
  repeats?: [number, number][];
  /** Every instrument part of the score, in score order — for the Listen part picker.
   *  Absent on older servers; a single-part piece has one entry. */
  parts?: ScorePart[];
  /** Which part `notes` was read from (index into `parts`). Absent on older servers. */
  part_index?: number;
  notes: ExpectedNote[];
}

export type NoteGrade = "green" | "yellow" | "red" | "missing";

/** One graded pitch within a double stop / chord. */
export interface PitchResult {
  pitch_name: string;
  target_hz: number;
  detected_hz: number | null;
  cents_off: number | null;
  grade: NoteGrade;
  /** When the expected pitch wasn't found, the note actually played here instead
   *  (a neighbour misread, e.g. "F4" for an expected E4). Feedback only — older
   *  servers omit these, so they're optional. */
  played_name?: string | null;
  played_hz?: number | null;
  played_cents?: number | null;
  /** This voice had nothing of its own to measure — an octave, unison or twelfth
   *  sitting under the lower stop's partial — and was graded as one event with that
   *  stop. Its cents are the lower voice's; the report says so instead of "+0¢".
   *  Older servers omit it. */
  assumed?: boolean;
}

/** Expressive/tone metrics for one note (vibrato, steadiness, dynamics). */
export interface NoteMetrics {
  vibrato_rate_hz: number | null;
  vibrato_extent_cents: number | null;
  steadiness_cents: number | null;
  drift_cents: number | null;
  loudness_db: number | null;
  /**
   * How the player approached the note's pitch within it — "scoop_up",
   * "scoop_down", "land_flat_then_correct", "land_sharp_then_correct", or "steady"
   * (null when the note was too short/quiet to judge). Absent on older servers.
   */
  intonation_gesture?: string | null;
  /** The pitch swing (cents) the gesture moved through, for the detail popup. */
  gesture_magnitude_cents?: number | null;
  /** Attack-segment / body-segment median cents vs target (gesture anchors). */
  onset_cents?: number | null;
  body_cents?: number | null;
}

export interface NoteResult {
  index: number;
  pitch_name: string;
  target_hz: number;
  detected_hz: number | null;
  cents_off: number | null;
  grade: NoteGrade;
  timing_ms_off: number | null;
  /** Detector confidence (0–1): frame-to-frame pitch agreement over the note's
   *  window — how reliable this reading is. Only shown when the report is
   *  `confidence_calibrated` (older servers sent a loudness proxy here). Absent on
   *  older servers. */
  confidence?: number | null;
  /** Per-pitch breakdown for a double stop / chord (empty for single notes). */
  chord_notes?: PitchResult[];
  /** Richer expressive metrics (present when the report was enriched). */
  metrics?: NoteMetrics | null;
  /** Sharp allowance applied + label ("leading tone") when expressive grading excused sharpness. */
  expressive_bonus?: number;
  expressive_role?: string;
  /** Position in the piece, in quarter-note beats from the top — used to place this
   *  result on the rendered notation (the annotated sheet view). */
  beat_start?: number;
  duration_beats?: number;
  /** Whole-octave offset of the played pitch from the target (0/absent = none, +1 =
   *  an octave high, -1 an octave low). Annotate-only — the grade stays octave-
   *  invariant, so this only flags "right note, wrong octave". Absent on older servers. */
  octave_off?: number;
  /** Printed measure number (music21; a pickup bar is 0). Already sent by the
   *  server (it drives weakest-measure coaching); absent on older servers. */
  measure?: number | null;
}

/** Take-level qualitative analysis: tendencies, tone, and what to practise. */
export interface ReportAnalysis {
  detector_engine: string;
  /** True when per-note `confidence` is a real detector confidence (frame pitch-
   *  agreement) rather than the old loudness proxy. Absent on older servers, which
   *  is exactly why the client hides the per-note Confidence stat until present. */
  confidence_calibrated?: boolean;
  pitch_tendency_cents: number | null;
  sharp_note_count: number;
  flat_note_count: number;
  /** Signed mean ms off the beat (- early/rushing, + late/dragging). Absent on older
   *  servers; null when too few notes were timed to say. */
  timing_tendency_ms?: number | null;
  steadiness_cents: number | null;
  vibrato_rate_hz: number | null;
  vibrato_extent_cents: number | null;
  vibrato_coverage: number | null;
  dynamic_range_db: number | null;
  weakest_notes: { index: number; pitch_name: string; grade: NoteGrade; cents_off: number | null }[];
  /** Lowest-scoring measures (intonation credit /100) + their beat bounds, for drills. */
  weakest_measures?: {
    measure: number;
    score: number;
    note_count: number;
    beat_start?: number;
    beat_end?: number;
  }[];
  /** Take-level tally of intonation gestures, e.g. { scoop_up: 4 }. Absent on older
   *  servers; the recurrence cue is already folded into `recommendations`. */
  gesture_counts?: Record<string, number> | null;
  recommendations: string[];
}

export interface PerformanceReport {
  overall_score: number;
  pitch_score: number;
  rhythm_score: number | null;
  notes: NoteResult[];
  /** Qualitative analysis + coaching (present when enriched). */
  analysis?: ReportAnalysis | null;
  /** Bad-take / low-coverage warnings (clipping, too quiet, wrong piece…). */
  warnings?: string[];
  /** Tempo (BPM) grading actually used — fitted to the take when auto-tempo is on. */
  tempo_bpm?: number | null;
  /** The tempo per-note timing was measured against — the metronome on a live take,
   *  else the fitted tempo. Absent on older servers. */
  timing_bpm?: number | null;
  /** Leading silence (ms) trimmed from the front of the take — where sound begins
   *  in the original recording. With tempo_bpm, anchors a playback cursor. */
  audio_offset_ms?: number | null;
}

