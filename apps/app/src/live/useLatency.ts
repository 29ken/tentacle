/**
 * Persisted per-device latency, set by the calibration tool and read by the live
 * scorer to compensate mic-capture delay. Stored in localStorage directly (guarded
 * so it no-ops under a non-functional localStorage, e.g. Node/vitest) to avoid a
 * dependency on any larger settings store.
 *
 * Calibration is PER AUDIO ROUTE: the phone speaker, wired headphones and each
 * Bluetooth device have different delays (Bluetooth alone adds 100+ ms), so a
 * single number silently goes wrong the moment the output changes. Every
 * measurement is therefore also filed under the active route's profile, and
 * `syncRoute()` re-applies the right profile when a live surface mounts — with a
 * `routeCalibrated` flag so the UI can nudge for routes never calibrated.
 */
import { create } from "zustand";
import { detectAudioRoute, type AudioRoute } from "../audio/audioRoute.ts";
import { canStore } from "../state/canStore.ts";

const KEY = "tentacle.latency.inputMs";
const PROF_KEY = "tentacle.latency.profiles";

/** Stable profile key for an output route. Includes the device name so two
 *  different Bluetooth headsets keep separate entries; null (web / detection
 *  unavailable) is one shared bucket. */
export function routeKeyOf(route: AudioRoute | null): string {
  return route ? `${route.port}:${route.name}` : "default";
}

/** Pure resolution: the saved profile wins; an uncalibrated route keeps the
 *  active value (better than zeroing a plausibly-close calibration) but is
 *  flagged so the UI can suggest recalibrating. */
export function resolveRoute(
  profiles: Record<string, number>,
  route: AudioRoute | null,
  activeMs: number,
): { inputMs: number; routeCalibrated: boolean } {
  const saved = profiles[routeKeyOf(route)];
  return saved != null
    ? { inputMs: saved, routeCalibrated: true }
    : { inputMs: activeMs, routeCalibrated: false };
}

function load(): number {
  if (!canStore()) return 0;
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw == null ? 0 : Number(raw);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  } catch {
    return 0;
  }
}

function persist(v: number): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, String(v));
  } catch {
    /* ignore */
  }
}

function loadProfiles(): Record<string, number> {
  if (!canStore()) return {};
  try {
    const raw = localStorage.getItem(PROF_KEY);
    const p = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(p)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function persistProfiles(p: Record<string, number>): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(PROF_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

interface LatencyState {
  /** Estimated mic-capture latency in ms (0 = uncalibrated). */
  inputMs: number;
  /** Human-readable active output route (null until detected / off iOS). */
  routeName: string | null;
  /** False when the active route has no saved calibration of its own. */
  routeCalibrated: boolean;
  /** Persist a freshly-measured input latency (also filed under the active route). */
  setInputMs: (ms: number) => void;
  /** Forget the calibration (and the active route's profile). */
  clear: () => void;
  /** Detect the output route and apply its saved profile, if any. */
  syncRoute: () => Promise<void>;
}

export const useLatency = create<LatencyState>((set) => ({
  inputMs: load(),
  routeName: null,
  routeCalibrated: false,
  setInputMs: (ms) => {
    const v = Math.max(0, Math.round(ms));
    persist(v);
    set({ inputMs: v, routeCalibrated: true });
    void detectAudioRoute().then((route) => {
      const profiles = loadProfiles();
      profiles[routeKeyOf(route)] = v;
      persistProfiles(profiles);
      set({ routeName: route?.name ?? null });
    });
  },
  clear: () => {
    persist(0);
    set({ inputMs: 0, routeCalibrated: false });
    void detectAudioRoute().then((route) => {
      const profiles = loadProfiles();
      delete profiles[routeKeyOf(route)];
      persistProfiles(profiles);
    });
  },
  syncRoute: async () => {
    const route = await detectAudioRoute();
    set((s) => {
      const r = resolveRoute(loadProfiles(), route, s.inputMs);
      if (r.routeCalibrated) persist(r.inputMs);
      return { ...r, routeName: route?.name ?? null };
    });
  },
}));

/**
 * The input latency a run should grade with: the ACTIVE route's profile, resolved now.
 *
 * `syncRoute` used to run only where the settings bar mounts, and every piece with
 * notation is played from the stage, which never mounts it. So a player who calibrated
 * on the speaker (45 ms) and then paired AirPods (profile: 190 ms) opened a library
 * piece and was graded with the speaker's number: every note window ~145 ms early,
 * legato notes bleeding into the wrong window, a take on the click reading as
 * "dragging". The run is the one place the route is guaranteed to be asked, so it asks
 * here, at start, and grades with the answer. Detection failing (or off iOS, where it
 * resolves null) keeps the active value rather than costing the run.
 */
export async function latencyForRun(): Promise<number> {
  try {
    await useLatency.getState().syncRoute();
  } catch {
    /* the active value stands */
  }
  return useLatency.getState().inputMs;
}
