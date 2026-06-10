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
    return request<LibrarySearchResponse>(`/library/search?${params.toString()}`);
  },

  /** Absolute URL to a library score's MusicXML (for OSMD / download). */
  libraryMusicXmlUrl(score: LibraryScore): string {
    return `${BASE_URL}${score.musicxml_url}`;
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

/** Category filters for the library search (all optional, ANDed). */
export interface LibraryFilters {
  instrument?: string;
  genre?: string;
  solo?: boolean;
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
}

/** A piece's full note timeline + tempo (from `/scores/{id}/notes` or library `/notes`). */
export interface ScoreTimeline {
  tempo_bpm: number;
  notes: ExpectedNote[];
}

export type NoteGrade = "green" | "yellow" | "red" | "missing";

export interface NoteResult {
  index: number;
  pitch_name: string;
  target_hz: number;
  detected_hz: number | null;
  cents_off: number | null;
  grade: NoteGrade;
  timing_ms_off: number | null;
}

export interface PerformanceReport {
  overall_score: number;
  pitch_score: number;
  rhythm_score: number | null;
  notes: NoteResult[];
}
