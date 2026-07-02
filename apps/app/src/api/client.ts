/**
 * Thin client for the FastAPI backend.
 *
 * The backend handles the heavy, off-device work (OMR + audio comparison) and
 * serves each piece's note timeline (parsed from MusicXML server-side). The live
 * tuner, pitch detection, metronome, practice drills, and real-time intonation
 * grading all run on-device — a fetched timeline is cached (state/scoreCache.ts)
 * so a piece replays and grades OFFLINE after its first fetch. What DOES go through
 * here: OMR, /analyze (the deep post-take report), audio comparison, the library,
 * and the one-time note-timeline fetch. See docs/ARCHITECTURE.md → Commercial /
 * Backend Architecture.
 */

import { loadAnalysisEngine } from "../state/useAnalysisEngine.ts";
import { loadSkillLevel } from "../state/useSkillLevel.ts";
import { readPersistedTimeline, writePersistedTimeline } from "../state/scoreCache.ts";

const DEFAULT_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, "") ?? "http://localhost:8000";

/** Settings can point the app at a different server (essential on a phone, where
 *  localhost is the device itself). Persisted; empty/unset = the build default. */
const BASE_URL_KEY = "tentacle.apiBase";

export function apiBaseUrl(): string {
  try {
    const v = localStorage.getItem(BASE_URL_KEY)?.trim();
    if (v) return v.replace(/\/$/, "");
  } catch {
    /* storage unavailable (Node/private mode) — use the default */
  }
  return DEFAULT_BASE_URL;
}

/** Persist a server override (null/empty = back to the build default). */
export function setApiBaseUrl(url: string | null): void {
  try {
    const v = url?.trim();
    if (v) localStorage.setItem(BASE_URL_KEY, v.replace(/\/$/, ""));
    else localStorage.removeItem(BASE_URL_KEY);
  } catch {
    /* ignore */
  }
}

export function defaultApiBaseUrl(): string {
  return DEFAULT_BASE_URL;
}

/** Hosts that are local-dev, not "credentials over the open internet": loopback,
 *  mDNS (*.local), RFC1918 private ranges, link-local, and Tailscale's CGNAT range. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  if (h.endsWith(".local") || h.endsWith(".localhost")) return true;
  return (
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
  );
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

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
}

export type JobStatus = "queued" | "processing" | "done" | "error";

/** OMR engine selection (mirrors the backend's ENGINE_CHOICES). */
export type OmrEngineChoice = "ensemble" | "remote" | "vision" | "oemer" | "audiveris";

export interface OmrJob {
  id: string;
  status: JobStatus;
  /** Human-readable current stage, e.g. "Detecting staff lines & symbols". */
  stage?: string | null;
  /** Coarse progress 0..1. */
  progress?: number;
  /** Present when status === "done": URL/key of the produced MusicXML. */
  result_musicxml_url?: string | null;
  /** Measures the pipeline flagged for human review (validator / engine disagreement). */
  flagged_measures?: number[];
  /** OMR engine that produced the result (e.g. "oemer"). */
  engine?: string | null;
  error?: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}${path}`, init);
  } catch (e) {
    // Deliberate aborts (stale searches) must pass through untranslated.
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    // fetch rejects with an opaque TypeError when the server is unreachable —
    // every section surfaces this message, so make it say what to actually do.
    throw new Error(
      "Can't reach the practice server. Check that it's running, and the server address in Settings.",
    );
  }
  if (!res.ok) {
    // Prefer the server's structured detail; never show a multi-KB traceback.
    const body = await res.text().catch(() => "");
    let detail = body;
    try {
      detail = (JSON.parse(body) as { detail?: string }).detail ?? body;
    } catch {
      /* not JSON */
    }
    if (detail.length > 300) detail = `${detail.slice(0, 300)}…`;
    throw new Error(`API ${res.status} ${res.statusText}${detail ? `: ${detail}` : ""}`);
  }
  return res.json() as Promise<T>;
}

/**
 * Session cache for note timelines. PlayAlong, the Listen preview, and measure
 * drills all fetch the same `/notes` payload for the same piece (the server
 * parses a whole score per request); cache the in-flight promise, LRU-bounded.
 * Failed fetches are evicted so a retry can succeed.
 */
const timelineCache = new Map<string, Promise<ScoreTimeline>>();
const TIMELINE_CACHE_MAX = 20;

/** `?part=N` for a chosen instrument part, or "" for the default soloist. */
function partQuery(part?: number): string {
  return part == null ? "" : `?part=${part}`;
}

/**
 * Stable per-piece cache key (in-memory + durable tiers share it). A piece's
 * timeline never changes for a given part, so the same key identifies it across
 * the session cache, the durable Cache Storage tier, and the repertoire prefetch.
 */
export function timelineKey(target: AnalyzeTarget, part?: number): string {
  const base = typeof target === "string" ? `builtin:${target}` : `${target.source}:${target.id}`;
  return `${base}:${part ?? ""}`;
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

  health(): Promise<HealthResponse> {
    return request<HealthResponse>("/health");
  },

  /**
   * Upload a sheet-music image/PDF and enqueue an OMR job. The server stores the
   * file, runs the pipeline (oemer -> validators), and returns a job to poll.
   */
  createOmrJob(file: File, instrument?: string, engine?: OmrEngineChoice): Promise<OmrJob> {
    const form = new FormData();
    form.append("file", file);
    if (instrument) form.append("instrument", instrument);
    if (engine) form.append("engine", engine);
    return request<OmrJob>("/jobs", { method: "POST", body: form });
  },

  getOmrJob(id: string): Promise<OmrJob> {
    return request<OmrJob>(`/jobs/${id}`);
  },

  /** Absolute URL to a finished job's MusicXML (for OSMD rendering / download). */
  resultUrl(job: OmrJob): string | null {
    return job.result_musicxml_url ? `${apiBaseUrl()}${job.result_musicxml_url}` : null;
  },

  /** Built-in library pieces available for score-based scoring. */
  listScores(): Promise<{ scores: ScoreInfo[] }> {
    return request<{ scores: ScoreInfo[] }>("/scores");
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
    // The player's chosen detector (Settings → Accuracy). Uploads can afford a
    // heavier engine than the live path; the server falls back if it's unavailable.
    form.append("pitch_engine", loadAnalysisEngine());
    // Intonation strictness (Settings → level / useSkillLevel); omitted when unset,
    // so the deep report grades at the historical 15/35 bands, like the live scorer.
    const level = loadSkillLevel();
    if (level) form.append("level", level);
    return request<PerformanceReport>("/analyze", { method: "POST", body: form });
  },

  /**
   * The note timeline + tempo for a built-in piece — feeds on-device live
   * play-along (SmartMusic-style real-time scoring), not the upload-and-grade path.
   * `part` picks an instrument part for the Listen preview (omit for the soloist).
   */
  getScoreNotes(id: string, part?: number): Promise<ScoreTimeline> {
    return cachedTimeline(timelineKey(id, part), () =>
      request<ScoreTimeline>(`/scores/${encodeURIComponent(id)}/notes${partQuery(part)}`),
    );
  },

  /** The note timeline + tempo for a library score (PDMX etc.) — for live play-along. */
  getLibraryNotes(source: string, id: string, part?: number): Promise<ScoreTimeline> {
    return cachedTimeline(timelineKey({ source, id }, part), () =>
      request<ScoreTimeline>(
        `/library/${encodeURIComponent(source)}/${encodeURIComponent(id)}/notes${partQuery(part)}`,
      ),
    );
  },

  /** Fetch the timeline for either a built-in id or a library reference. `part`
   *  selects an instrument part (the Listen preview's part picker); omit for the
   *  default soloist. */
  getTimeline(target: AnalyzeTarget, part?: number): Promise<ScoreTimeline> {
    return typeof target === "string"
      ? api.getScoreNotes(target, part)
      : api.getLibraryNotes(target.source, target.id, part);
  },

  /** Parse an uploaded MusicXML (or .mxl) into a note timeline (bring-your-own-piece). */
  scoreNotesFromXml(musicXml: string | File): Promise<ScoreTimeline> {
    const form = new FormData();
    if (musicXml instanceof File) {
      form.append("score", musicXml, musicXml.name);
    } else {
      form.append("score", new Blob([musicXml], { type: "application/xml" }), "score.musicxml");
    }
    return request<ScoreTimeline>("/score/notes", { method: "POST", body: form });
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
    form.append("pitch_engine", loadAnalysisEngine());
    const level = loadSkillLevel();
    if (level) form.append("level", level);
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

  /** Absolute URL to a library score's MusicXML (for OSMD / download). */
  libraryMusicXmlUrl(score: LibraryScore): string {
    return `${apiBaseUrl()}${score.musicxml_url}`;
  },

  /** Absolute URL to a built-in piece's MusicXML (for OSMD notation). */
  scoreMusicXmlUrl(id: string): string {
    return `${apiBaseUrl()}/scores/${encodeURIComponent(id)}/musicxml`;
  },

  /**
   * "Play against a pro" (Phase 5): compare your take to a reference recording via
   * chroma + DTW. Returns an overall similarity, a per-segment breakdown, and where
   * you ran ahead of / behind the reference. No score needed — pure audio-to-audio.
   */
  compare(audio: File, reference: File, segments = 12): Promise<ComparisonReport> {
    const form = new FormData();
    form.append("audio", audio);
    form.append("reference", reference);
    form.append("segments", String(segments));
    return request<ComparisonReport>("/compare", { method: "POST", body: form });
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
  /** "musicxml" = renderable/scoreable here; "external" = links out (e.g. IMSLP PDF). */
  kind?: "musicxml" | "external";
  external_url?: string | null;
  musicxml_url: string;
  /** When this score is one movement of a split multi-movement work: movements of
   *  the same work share `work_uid` and order by `movement_number`. */
  work_uid?: string | null;
  movement_number?: number | null;
}

export type LibrarySort = "relevance" | "composer" | "title";

/** Result format: playable MusicXML (default), external PDF links (IMSLP), or both. */
export type LibraryFormat = "musicxml" | "pdf" | "all";

/** Category filters for the library search (all optional, ANDed). */
export interface LibraryFilters {
  instrument?: string;
  genre?: string;
  solo?: boolean;
  format?: LibraryFormat;
}

export interface LibrarySearchResponse {
  results: LibraryScore[];
  total: number;
  page: number;
  per_page: number;
  sources: string[];
}

export interface ScoreInfo {
  id: string;
  title: string;
  tempo_bpm: number;
  note_count: number;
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
  /** Leading silence (ms) trimmed from the front of the take — where sound begins
   *  in the original recording. With tempo_bpm, anchors a playback cursor. */
  audio_offset_ms?: number | null;
}

/** One slice of the reference timeline, scored against the user's take (Phase 5). */
export interface SegmentScore {
  index: number;
  start_ref_s: number;
  end_ref_s: number;
  similarity: number;
  timing_offset_s: number;
  grade: "green" | "yellow" | "red";
}

/** Result of "play against a pro" — audio-to-audio DTW comparison. */
export interface ComparisonReport {
  overall_score: number;
  duration_user_s: number;
  duration_ref_s: number;
  tempo_ratio: number;
  mean_timing_offset_s: number;
  segments: SegmentScore[];
  recommendations: string[];
}
