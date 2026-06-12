/**
 * Thin client for the FastAPI backend.
 *
 * The backend handles only the heavy, off-device work (OMR + audio comparison).
 * Everything else (tuner, pitch, practice, playback, scoring) runs on-device and
 * does NOT go through here. See ROADMAP.md → Commercial / Backend Architecture.
 */

const BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, "") ?? "http://localhost:8000";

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
  const res = await fetch(`${BASE_URL}${path}`, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`API ${res.status} ${res.statusText}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  baseUrl: BASE_URL,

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
    return job.result_musicxml_url ? `${BASE_URL}${job.result_musicxml_url}` : null;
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
    return request<PerformanceReport>("/analyze", { method: "POST", body: form });
  },

  /**
   * The note timeline + tempo for a built-in piece — feeds on-device live
   * play-along (SmartMusic-style real-time scoring), not the upload-and-grade path.
   */
  getScoreNotes(id: string): Promise<ScoreTimeline> {
    return request<ScoreTimeline>(`/scores/${encodeURIComponent(id)}/notes`);
  },

  /** The note timeline + tempo for a library score (PDMX etc.) — for live play-along. */
  getLibraryNotes(source: string, id: string): Promise<ScoreTimeline> {
    return request<ScoreTimeline>(
      `/library/${encodeURIComponent(source)}/${encodeURIComponent(id)}/notes`,
    );
  },

  /** Fetch the timeline for either a built-in id or a library reference. */
  getTimeline(target: AnalyzeTarget): Promise<ScoreTimeline> {
    return typeof target === "string"
      ? api.getScoreNotes(target)
      : api.getLibraryNotes(target.source, target.id);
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
  ): Promise<LibrarySearchResponse> {
    const params = new URLSearchParams({ q, page: String(page), per_page: String(perPage), sort });
    if (source) params.set("source", source);
    if (filters?.instrument) params.set("instrument", filters.instrument);
    if (filters?.genre) params.set("genre", filters.genre);
    if (filters?.solo) params.set("solo", "true");
    if (filters?.format) params.set("format", filters.format);
    return request<LibrarySearchResponse>(`/library/search?${params.toString()}`);
  },

  /** Absolute URL to a library score's MusicXML (for OSMD / download). */
  libraryMusicXmlUrl(score: LibraryScore): string {
    return `${BASE_URL}${score.musicxml_url}`;
  },

  /** Absolute URL to a built-in piece's MusicXML (for OSMD notation). */
  scoreMusicXmlUrl(id: string): string {
    return `${BASE_URL}/scores/${encodeURIComponent(id)}/musicxml`;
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
}

/** A piece's full note timeline + tempo (from `/scores/{id}/notes` or library `/notes`). */
export interface ScoreTimeline {
  tempo_bpm: number;
  /** Bar length in quarter-note beats (4 for 4/4, 3 for 3/4…); for metronome accents. */
  beats_per_measure?: number;
  /** Anacrusis length in beats — the offset of the first downbeat (0 = no pickup). */
  pickup_beats?: number;
  /** Embedded work title, when present (uploaded-MusicXML path). */
  title?: string | null;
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
}

/** Expressive/tone metrics for one note (vibrato, steadiness, dynamics). */
export interface NoteMetrics {
  vibrato_rate_hz: number | null;
  vibrato_extent_cents: number | null;
  steadiness_cents: number | null;
  drift_cents: number | null;
  loudness_db: number | null;
}

export interface NoteResult {
  index: number;
  pitch_name: string;
  target_hz: number;
  detected_hz: number | null;
  cents_off: number | null;
  grade: NoteGrade;
  timing_ms_off: number | null;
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
}

/** Take-level qualitative analysis: tendencies, tone, and what to practise. */
export interface ReportAnalysis {
  detector_engine: string;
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
