/**
 * The mic's lifecycle under the two things that break it: the app leaving the
 * screen while a start is in flight, and the watchdog reopening a mic that has
 * gone deaf. Both are races between an async start(), stop(), and a generation
 * counter, and the failures they guard are the kind that never surface in a
 * log — a mic left open on a component that no longer exists, a "grant
 * permission" hint over a permission that IS granted, an indicator flickering
 * every second for the rest of a session.
 *
 * There is no React test renderer in this suite, so `react` is replaced by a
 * hook runtime just big enough for this hook: cells in call order, effects run
 * after each render when their deps change, and a state setter that re-renders
 * synchronously. The browser audio graph is stubbed to the members usePitch
 * touches; the mic and the native audio-session round-trip are promises the
 * tests settle by hand, because the ORDER in which they settle is the whole
 * subject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRACE_MS, IDLE_AFTER, IDLE_GRACE_MS, WATCH_MS } from "./micWatchdog.ts";

// ── The hook runtime ─────────────────────────────────────────────────────────
type Cell = Record<string, unknown>;
let cells: Cell[] = [];
let cursor = 0;
let pending: { i: number; fn: () => void | (() => void); deps?: unknown[] }[] = [];
let mounted = false;
let committing = false;
let dirty = false;
let component: (() => unknown) | null = null;
let latest: unknown;

const sameDeps = (a?: unknown[], b?: unknown[]) =>
  !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

function render(): void {
  if (!mounted || !component) return;
  do {
    dirty = false;
    cursor = 0;
    pending = [];
    latest = component();
    committing = true;
    for (const e of pending) {
      const cell = (cells[e.i] ??= {});
      if (cell.ran && sameDeps(cell.deps as unknown[] | undefined, e.deps)) continue;
      (cell.cleanup as (() => void) | undefined)?.();
      cell.cleanup = e.fn() ?? undefined;
      cell.deps = e.deps;
      cell.ran = true;
    }
    committing = false;
  } while (dirty && mounted);
}

function schedule(): void {
  if (!mounted) return;
  if (committing) dirty = true;
  else render();
}

vi.mock("react", () => {
  const useState = (init: unknown) => {
    const i = cursor++;
    const cell = (cells[i] ??= { v: typeof init === "function" ? (init as () => unknown)() : init });
    cell.set ??= (u: unknown) => {
      const next = typeof u === "function" ? (u as (p: unknown) => unknown)(cell.v) : u;
      if (Object.is(next, cell.v)) return;
      cell.v = next;
      schedule();
    };
    return [cell.v, cell.set];
  };
  const useRef = (init: unknown) => {
    const i = cursor++;
    return (cells[i] ??= { current: init });
  };
  const useCallback = (fn: unknown, deps: unknown[]) => {
    const i = cursor++;
    const cell = cells[i];
    if (cell && sameDeps(cell.deps as unknown[], deps)) return cell.fn;
    cells[i] = { fn, deps };
    return fn;
  };
  const useEffect = (fn: () => void | (() => void), deps?: unknown[]) => {
    pending.push({ i: cursor++, fn, deps });
  };
  const api = {
    useState,
    useRef,
    useCallback,
    useEffect,
    useMemo: (fn: () => unknown) => fn(),
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(),
    useDebugValue: () => {},
  };
  return { ...api, default: api };
});

function mount<T>(fn: () => T): { result: () => T; unmount: () => void } {
  cells = [];
  component = fn;
  mounted = true;
  render();
  return {
    result: () => latest as T,
    unmount: () => {
      mounted = false;
      for (const cell of cells) (cell?.cleanup as (() => void) | undefined)?.();
      component = null;
    },
  };
}

// ── The platform ─────────────────────────────────────────────────────────────
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeTrack {
  readyState: string;
  muted: boolean;
  stop: () => void;
}
interface FakeStream {
  track: FakeTrack;
  getTracks: () => FakeTrack[];
  getAudioTracks: () => FakeTrack[];
}
function fakeStream(): FakeStream {
  const track: FakeTrack = { readyState: "live", muted: false, stop: vi.fn() };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

/** Every mic request, in order, each settled by the test. */
const micRequests: Deferred<FakeStream>[] = [];
/** Every native session restore, in order, each settled by the test. */
const sessionRestores: Deferred<void>[] = [];
/** When the mic should simply open: the stream each request resolves to. */
let autoMic: (() => FakeStream) | null = null;
let autoRestore = false;

vi.mock("../audio/mic.ts", () => ({
  getMicStream: () => {
    const d = deferred<FakeStream>();
    micRequests.push(d);
    if (autoMic) d.resolve(autoMic());
    return d.promise;
  },
}));
vi.mock("../metronome/audioSession.ts", () => ({
  restoreAudioSession: () => {
    const d = deferred<void>();
    sessionRestores.push(d);
    if (autoRestore) d.resolve();
    return d.promise;
  },
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@capacitor/app", () => ({ App: { addListener: () => Promise.resolve({ remove() {} }) } }));
vi.mock("../audio/playingSignal.ts", () => ({ markPlayingPitched: () => {} }));
vi.mock("../state/studioListener.ts", () => ({ feedStudioPitch: () => {} }));
// The zustand stores are bound to the REAL react (node_modules is not run through
// the mock), so the two the hook reads are stood in for as plain selectors.
vi.mock("../state/useA4.ts", () => {
  const state = { a4: 442, setA4: () => {} };
  const useA4 = (sel: (s: typeof state) => unknown) => sel(state);
  useA4.getState = () => state;
  return { useA4 };
});
vi.mock("../state/useInstrument.ts", () => {
  const state = { instrument: { low: 55, high: 105 } };
  const useInstrument = (sel: (s: typeof state) => unknown) => sel(state);
  useInstrument.getState = () => state;
  return { useInstrument };
});

class FakeAudioContext {
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  audioWorklet = { addModule: () => Promise.resolve() };
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
  createMediaStreamSource = () => ({ connect() {} });
  createGain = () => ({
    gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
    connect() {},
    disconnect() {},
  });
}
class FakeWorkletNode {
  port = { onmessage: null as unknown, postMessage() {} };
  disconnect() {}
}

const docListeners = new Map<string, Set<() => void>>();
const fakeDocument = {
  visibilityState: "visible",
  addEventListener: (type: string, fn: () => void) => {
    (docListeners.get(type) ?? docListeners.set(type, new Set()).get(type)!).add(fn);
  },
  removeEventListener: (type: string, fn: () => void) => {
    docListeners.get(type)?.delete(fn);
  },
};
function setVisibility(state: "visible" | "hidden"): void {
  fakeDocument.visibilityState = state;
  for (const fn of [...(docListeners.get("visibilitychange") ?? [])]) fn();
}

/** Let every settled promise in the chain run its continuation. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const { usePitch } = await import("./usePitch.ts");

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  micRequests.length = 0;
  sessionRestores.length = 0;
  autoMic = null;
  autoRestore = false;
  docListeners.clear();
  fakeDocument.visibilityState = "visible";
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", globalThis);
});

afterEach(() => {
  mounted = false;
  component = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("usePitch: the mic across the app leaving the screen", () => {
  it("lets a start abandoned across the background fail without killing the one that replaced it", async () => {
    const h = mount(() => usePitch());
    void h.result().start();
    await settle();
    expect(h.result().status).toBe("requesting");
    expect(micRequests).toHaveLength(1);

    // The app goes away with the first request still pending, then comes back:
    // the return heal abandons that attempt (stop) and issues a fresh one.
    setVisibility("hidden");
    setVisibility("visible");
    await settle();
    expect(micRequests).toHaveLength(2);

    // The abandoned request now settles — refused, as a request that spanned the
    // background is — AFTER the fresh one was issued…
    micRequests[0].reject(new Error("NotAllowedError"));
    await settle();
    // …and then the fresh one is granted.
    const granted = fakeStream();
    micRequests[1].resolve(granted);
    await settle();

    expect(h.result().status).toBe("running");
    expect(h.result().error).toBeNull();
    expect(granted.track.stop).not.toHaveBeenCalled();
    h.unmount();
    expect(granted.track.stop).toHaveBeenCalled();
  });
});

describe("usePitch: the watchdog reopening a deaf mic", () => {
  /** A running hook whose capture track iOS has just taken away. */
  async function deafMic() {
    autoMic = fakeStream;
    const h = mount(() => usePitch());
    void h.result().start();
    await settle();
    expect(h.result().status).toBe("running");
    micRequests[0].promise.then((s) => (s.track.muted = true));
    await settle();
    return h;
  }

  it("does not reopen the mic for a component that was unmounted mid-restart", async () => {
    const h = await deafMic();
    // Past the grace, the next check decides on a restart: the mic is released
    // and the native session restore is awaited…
    await vi.advanceTimersByTimeAsync(GRACE_MS + WATCH_MS);
    expect(sessionRestores).toHaveLength(1);
    expect(micRequests).toHaveLength(1);
    // …during which the player backs out of the view.
    h.unmount();
    sessionRestores[0].resolve();
    await settle();
    // Nothing may open a mic now: no stop() will ever run again for this hook.
    expect(micRequests).toHaveLength(1);
  });

  it("backs off between reopens instead of churning a mic something else holds", async () => {
    autoRestore = true;
    await deafMic();
    const opens: number[] = [];
    const first = micRequests.length;
    // A minute of the mic staying muted, every reopen succeeding and going deaf.
    const end = performance.now() + 60_000;
    while (performance.now() < end) {
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      while (opens.length < micRequests.length - first) {
        opens.push(performance.now());
        micRequests[first + opens.length - 1].promise.then((s) => (s.track.muted = true));
      }
      await settle();
    }
    // Enough reopens to have reached the long grace — and once there, the gap
    // between reopens has to BE that grace, not the short one every start arms.
    expect(opens.length).toBeGreaterThan(IDLE_AFTER);
    const gaps = opens.slice(IDLE_AFTER + 1).map((t, i) => t - opens[IDLE_AFTER + i]);
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(IDLE_GRACE_MS);
  });
});
