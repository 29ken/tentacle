/**
 * The mic-hook probe — `usePitch` mounted for real, in a real browser, with a fake
 * microphone, walked through the three ways the mic has died on a phone.
 *
 * 269 test files and not one renders a hook; the two defects only ever found on a
 * device — the mic going deaf (#713) and a resume wedging it on "requesting" — lived
 * in exactly the code no test touches. jsdom would not have caught either: it has no
 * AudioContext, no MediaStream, nothing to go deaf. Chromium with
 * `--use-fake-device-for-media-stream` has all of it, so this drives the real hook
 * through the real WebAudio graph and the real watchdog, and the bugs above are the
 * scenarios. The runner is eval/mic/run.mjs; CI runs it in the client job.
 *
 * Three scenarios, each a question the phone once answered "no" to:
 *   opens  — does start() reach "running" and deliver frames?
 *   deaf   — the capture track dies underneath a running mic (iOS taking it for a
 *            call): does the watchdog notice and bring frames back, unasked?
 *   wedge  — the app goes away mid-start and the AudioContext's resume() never
 *            settles (iOS builds it into a session we no longer hold): on return, is
 *            the mic restarted, or does it sit on "requesting" for ever?
 *   run    — useLiveScore, which composes usePitch: does starting a graded run open
 *            the mic and reach the count-in? (Its mic lifecycle is the one above.)
 *
 * Deliberately not a vitest: the point is the browser.
 */
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { usePitch, type PitchStatus } from "../../src/pitch/usePitch.ts";
import { useLiveScore } from "../../src/live/useLiveScore.ts";
import { timelineFromNotes } from "../../src/live/timeline.ts";

interface Tap {
  status: () => PitchStatus;
  frames: () => number;
  start: () => Promise<boolean>;
  stop: () => void;
}

let tap: Tap | null = null;

function Probe() {
  const frames = useRef(0);
  const pitch = usePitch({ onFrame: () => void frames.current++ });
  const statusRef = useRef<PitchStatus>(pitch.status);
  statusRef.current = pitch.status;
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    tap = {
      status: () => statusRef.current,
      frames: () => frames.current,
      start: pitch.start,
      stop: pitch.stop,
    };
    setMounted(true);
    return () => {
      tap = null;
    };
  }, [pitch.start, pitch.stop]);
  return <pre id="state">{mounted ? `${pitch.status} · ${pitch.error ?? ""}` : "mounting"}</pre>;
}

interface LiveTap {
  status: () => string;
  phase: () => string;
  start: () => Promise<unknown>;
  stop: () => void;
}
let liveTap: LiveTap | null = null;

function LiveProbe() {
  const live = useLiveScore();
  const ref = useRef({ status: live.status, phase: live.phase });
  ref.current = { status: live.status, phase: live.phase };
  useEffect(() => {
    liveTap = {
      status: () => ref.current.status,
      phase: () => ref.current.phase,
      // Two notes at 120 bpm: the shortest run that has a count-in and a first note.
      start: () =>
        live.start(
          timelineFromNotes("probe", 120, [
            { index: 0, pitch_name: "A4", target_hz: 440, beat_start: 0, duration_beats: 1, is_rest: false },
            { index: 1, pitch_name: "E5", target_hz: 659.26, beat_start: 1, duration_beats: 1, is_rest: false },
          ]),
        ),
      stop: live.stop,
    };
    return () => {
      liveTap = null;
    };
  }, [live.start, live.stop]);
  return <pre id="live">{`${live.status} · ${live.phase}`}</pre>;
}

// ---- the harness the runner drives ---------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms: number, what: string): Promise<void> {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (pred()) return;
    await sleep(50);
  }
  throw new Error(`timed out after ${ms}ms waiting for ${what} (status=${tap?.status()}, frames=${tap?.frames()})`);
}

/** The streams getUserMedia has handed out, so a scenario can kill a track from outside. */
const streams: MediaStream[] = [];
function tapGetUserMedia(): void {
  const md = navigator.mediaDevices;
  const real = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const s = await real(c);
    streams.push(s);
    return s;
  };
}

/** Pretend the page went off screen (and came back). usePitch listens to this. */
let hidden = false;
function fakeVisibility(): void {
  Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible"), configurable: true });
  Object.defineProperty(document, "hidden", { get: () => hidden, configurable: true });
}
function setHidden(v: boolean): void {
  hidden = v;
  document.dispatchEvent(new Event("visibilitychange"));
}

interface Result {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

async function scenario(name: string, body: () => Promise<string>): Promise<Result> {
  const t0 = performance.now();
  try {
    const detail = await body();
    return { name, ok: true, detail, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    return { name, ok: false, detail: String((e as Error)?.message ?? e), ms: Math.round(performance.now() - t0) };
  }
}

export async function run(): Promise<{ userAgent: string; results: Result[] }> {
  tapGetUserMedia();
  fakeVisibility();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    <StrictMode>
      <Probe />
    </StrictMode>,
  );
  await until(() => tap !== null, 5000, "the hook to mount");
  const t = () => tap!;
  const results: Result[] = [];

  results.push(
    await scenario("opens", async () => {
      const ok = await t().start();
      if (!ok) throw new Error("start() returned false");
      await until(() => t().status() === "running", 5000, '"running"');
      const before = t().frames();
      await until(() => t().frames() >= before + 5, 5000, "five frames");
      return `running, ${t().frames()} frames`;
    }),
  );

  results.push(
    await scenario("deaf", async () => {
      // The mic is running. Kill its capture track the way iOS does when it takes
      // the input for a call: the track ends, the graph keeps running, nothing says
      // a word. The watchdog sees a dead track and reopens the mic on its own.
      await until(() => t().status() === "running", 5000, "a running mic to kill");
      const live = streams.at(-1);
      if (!live) throw new Error("no stream to kill");
      live.getAudioTracks().forEach((tr) => tr.stop());
      const t0 = performance.now();
      const before = t().frames();
      // A new stream is the proof of a restart; new frames the proof it works.
      await until(() => streams.length >= 2 && streams.at(-1) !== live, 8000, "a new getUserMedia");
      await until(() => t().status() === "running" && t().frames() >= before + 5, 8000, "frames after the restart");
      return `revived in ${Math.round(performance.now() - t0)}ms (${streams.length} streams)`;
    }),
  );

  results.push(
    await scenario("wedge", async () => {
      // Leave the app, then start the mic while away with a resume() that never
      // settles — the shape of the iOS bug exactly. Then come back.
      t().stop();
      await until(() => t().status() === "idle", 3000, "idle before the wedge");
      // On the phone it is the resume-with-the-worklet-fetch-behind-it that never
      // settles. Chromium with autoplay allowed hands out a context that is already
      // running, so the awaited step that follows — the worklet module load — is the
      // one to hang; start() is then exactly as stuck as on the device.
      const proto = AudioWorklet.prototype;
      const realAdd = proto.addModule;
      proto.addModule = () => new Promise<void>(() => {}); // never
      const pending = t().start(); // the start that will span the background
      await until(() => t().status() === "requesting", 3000, '"requesting"');
      // Now the app goes away, with the start still in flight. Order matters and is
      // the real one: the hook only counts an absence it witnessed while the start
      // was pending — a stray visibility flap must not restart a mic mid-permission
      // prompt — so the leaving has to happen AFTER start() armed its listeners.
      setHidden(true);
      await sleep(600); // long enough that a healthy start would have finished
      if (t().status() !== "requesting") throw new Error(`expected the wedge, got ${t().status()}`);
      proto.addModule = realAdd; // the session is ours again
      const before = t().frames();
      setHidden(false); // arrived(): a real absence + "requesting" → stop() + start()
      await until(() => t().status() === "running", 8000, '"running" after the return');
      await until(() => t().frames() >= before + 5, 5000, "frames after the return");
      void pending.catch(() => {});
      return `healed on return: ${t().status()}`;
    }),
  );

  t().stop();
  await until(() => t().status() === "idle", 3000, "idle after the pitch scenarios");
  // Hand the mic over: two hooks at once would fight for it (audio/micOwners).
  root.unmount();
  await until(() => tap === null, 3000, "the pitch hook to unmount");

  results.push(
    await scenario("run", async () => {
      const liveRoot = createRoot(host);
      liveRoot.render(
        <StrictMode>
          <LiveProbe />
        </StrictMode>,
      );
      await until(() => liveTap !== null, 5000, "the live hook to mount");
      const l = () => liveTap!;
      void l().start();
      await until(() => l().status() === "running", 8000, 'the run\'s mic "running"');
      await until(() => l().phase() !== "idle", 8000, "the run to leave idle");
      const phase = l().phase();
      l().stop();
      liveRoot.unmount();
      return `mic running, phase ${phase}`;
    }),
  );

  return { userAgent: navigator.userAgent, results };
}
