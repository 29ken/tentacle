import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { PitchEngine } from "./detector.ts";
import { MedianSmoother, OneEuroFilter } from "./smoothing.ts";
import { describePitch, hzFromMidi, midiFromHz, type NoteReading } from "./notes.ts";
import { graceAfter, micAction, GRACE_MS, WATCH_MS } from "./micWatchdog.ts";
import { getMicStream } from "../audio/mic.ts";
import { restoreAudioSession } from "../metronome/audioSession.ts";
import { markPlayingPitched } from "../audio/playingSignal.ts";
import { useOwnsMic } from "../audio/micOwners.ts";
import { feedStudioPitch } from "../state/studioListener.ts";
import { useA4 } from "../state/useA4.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { nextDisplayClarity, nextDisplayReading } from "../tuner/steady.ts";

export type PitchStatus = "idle" | "requesting" | "running" | "error";

/** Must match WINDOW/HOP in /public/worklets/pitch-processor.js. */
const WINDOW = 4096;
const HOP = 1024;
/** Gates: reject silence/bow-noise so readings don't dance on nothing. */
const CLARITY_MIN = 0.9;
const RMS_MIN = 0.004;
/** Frames without a confident pitch before we blank the readout. */
const SILENCE_FRAMES = 4;
/** Ramp for an input-gain change — long enough not to be a click, short enough that
 *  only a frame or two straddles it (the window is 4096 samples ≈ 85 ms). */
const GAIN_RAMP_S = 0.02;

/**
 * Deterministic lag between a sound and its pitch reading, from the pipeline's
 * own constants: the detector reflects the MIDDLE of its sliding window
 * (WINDOW/2 samples) and the median-of-5 smoother trails by ~2 hops. Device
 * mic-capture latency is separate (measured by calibration); this part needs no
 * measuring. ~85 ms at 48 kHz. The live scorer shifts its grading clock by it.
 */
export function pitchPipelineDelayMs(sampleRate: number): number {
  return ((WINDOW / 2 + 2 * HOP) / sampleRate) * 1000;
}

/** Nudge a parked context back to life; refusals are the watchdog's business. */
function resumeContext(ctx: AudioContext): void {
  if (ctx.state === "running" || ctx.state === "closed") return;
  try {
    void ctx.resume().catch(() => {});
  } catch {
    /* a resume refused mid-interruption — the watchdog reopens the mic */
  }
}

interface WorkletMessage {
  /** null on silent frames — the worklet skips the window copy below RMS_MIN. */
  samples: Float32Array | null;
  rms: number;
}

/** One raw analysis hop, BEFORE the display gate (CLARITY_MIN). */
export interface PitchFrame {
  /** Raw MPM clarity (0..1); 0 when no periodic pitch was found this hop. Unlike
   *  the `clarity` handed to onReading, this is NOT gated on CLARITY_MIN, so a
   *  scratchy / noisy frame is visible here as a low value instead of vanishing. */
  clarity: number;
  /** Frame RMS (loudness) straight from the worklet — use to tell bowing from silence. */
  rms: number;
  /** Detected frequency (Hz); 0 when none was found. */
  hz: number;
  /** True when the frame passed the display gate (clarity ≥ CLARITY_MIN). */
  voiced: boolean;
  /** The raw time-domain analysis window (WINDOW samples), or null on a silent
   *  frame (below RMS_MIN — the worklet skips the copy). Exposed so a consumer can
   *  run its own frequency-domain read of the same hop — the live scorer's
   *  score-informed double-stop reader (live/chordReader.ts) FFTs this to grade the
   *  second voice. The single-pitch monophonic path never needs it. */
  samples: Float32Array | null;
  /** Sample rate (Hz) of `samples` — the device/AudioContext rate, needed to turn
   *  FFT bins into frequencies. Constant for the session. */
  sampleRate: number;
}

export interface UsePitchOptions {
  /**
   * Called for every analysis frame with the latest reading (or null when the
   * signal is gated out) and its clarity (0..1, the detector's periodicity ≈ tone
   * cleanliness). Lets consumers (live scorer, practice drills, bow-control check)
   * react per-frame without depending on React state cadence. Kept in a ref so the
   * latest callback is always used without re-subscribing the worklet.
   */
  onReading?: (reading: NoteReading | null, clarity: number) => void;
  /**
   * Like onReading, but the RAW, UNGATED per-hop stream — fires every frame with
   * clarity/rms/hz even when the signal is below the display gate. The bow-control
   * scorer needs this: a scratch drops clarity below CLARITY_MIN, and onReading
   * would simply drop those frames, hiding exactly the bad bowing we want to grade.
   */
  onFrame?: (frame: PitchFrame) => void;
  /**
   * Also record the mic to a Blob (via MediaRecorder) so the take can be played
   * back afterwards. Exposed as `recordingUrl` once the run stops. Off by default.
   */
  record?: boolean;
  /**
   * Open the mic with the browser/OS echo canceller ON. Default OFF — AEC is tuned
   * for speech and normally degrades sustained-tone pitch/clarity, which is why the
   * tuner and live scorer leave it off. It's opt-in for the bow-control check, where
   * the phone's own metronome click bleeds into the mic and drags the clarity score
   * down: there we'd rather let AEC try to subtract our known speaker output. Read
   * once at stream open (changing it takes effect on the next start()). EXPERIMENTAL —
   * we keep noiseSuppression/autoGainControl off (AGC would flatten loudness).
   */
  echoCancellation?: boolean;
  /**
   * Linear gain applied to the mic signal BEFORE the worklet, so every level the
   * pipeline thresholds against (the worklet's RMS_SILENT copy gate, RMS_MIN here,
   * and any absolute threshold a consumer layers on top) sees a normalised signal.
   * Default 1 — the tuner and live scorer are unaffected.
   *
   * This exists because how loudly a player happens to be captured is uncontrolled
   * (mic distance, phone model, how hard they bow) and `autoGainControl:false` means
   * nothing corrects it: bow control measured a swell-and-fade fault at 69 on the
   * calibration recordings and 93 on the same take captured 24 dB quieter, because
   * the quiet half of the fault fell under an absolute gate and stopped being graded.
   *
   * It is NOT automatic gain control: AGC is time-varying and would flatten the very
   * loudness envelope bow control grades. A caller sets ONE number and leaves it
   * alone for the run, which is a pure change of units — every ratio the scorer
   * measures (clarity, coefficient of variation, reversal rate) is unchanged by it.
   * The recorder taps the raw stream, so `recordingUrl` is never gained.
   */
  inputGain?: number;
}

export interface UsePitch {
  status: PitchStatus;
  reading: NoteReading | null;
  clarity: number;
  /** The shared, persisted A4 reference (state/useA4) — same value app-wide. */
  a4: number;
  setA4: (hz: number) => void;
  error: string | null;
  /** Open the mic. Resolves `true` once it is live (opened here, or already open),
   *  `false` when it is NOT — a stop() landed mid-warm-up, or the mic failed — so a
   *  caller about to grade a run can tell "no mic" from "listening" instead of
   *  counting in over silence. A start() that arrives while one is already in flight
   *  joins it (same promise) rather than opening a second stream. */
  start: () => Promise<boolean>;
  stop: () => void;
  /** Object URL of the recorded take (when `record` is on); null until a run ends. */
  recordingUrl: string | null;
  /** The pipeline's analysis lag at this device's sample rate (see pitchPipelineDelayMs). */
  pipelineDelayMs: number;
  /** `performance.now()` when MediaRecorder actually started (null if not recording).
   *  A stable getter (reads a ref) so callers see the live value after an async start —
   *  used to measure the count-in lead before the piece's beat 0 for the deep report. */
  getRecordStartPerf: () => number | null;
  /** Set the pre-worklet input gain (see the `inputGain` option) on a live mic, with
   *  a short ramp so the change itself doesn't put a click into the analysis window.
   *  Takes effect immediately, and is remembered for the next start(). */
  setInputGain: (gain: number) => void;
}

/**
 * Core on-device pitch hook (Phase 2 foundation, reused by the tuner, practice
 * drills, and live scoring). Opens the mic, streams windows from the pitch
 * worklet, runs pitchy(MPM)+our own YIN, gates on clarity/RMS, and
 * median-smooths the frequency. Exposes the nearest-note reading as state and,
 * optionally, every frame via onReading.
 */
export function usePitch(options: UsePitchOptions = {}): UsePitch {
  const [status, setStatus] = useState<PitchStatus>("idle");
  // Say so app-wide while this hook holds the mic, so the studio's passive loudness
  // monitor stands down rather than opening a second session beside it (they fight on
  // iOS). Claimed from "requesting" because the mic is ours from the moment we ask.
  useOwnsMic(status === "requesting" || status === "running");
  const [reading, setReading] = useState<NoteReading | null>(null);
  const [clarity, setClarity] = useState(0);
  // One A4 app-wide: read/write the shared persisted store so the tuner, scales,
  // live play-along, and previews can never disagree about the reference.
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  const [error, setError] = useState<string | null>(null);
  const [pipelineDelayMs, setPipelineDelayMs] = useState(() => pitchPipelineDelayMs(48000));

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const engineRef = useRef<PitchEngine | null>(null);
  const smootherRef = useRef(new MedianSmoother(5));
  // Second stage: adaptive smoothing in semitone space, so the steady-state
  // readout stops dancing but real note changes still snap through. Lower
  // minCutoff = calmer when steady; beta keeps note changes responsive.
  const euroRef = useRef(new OneEuroFilter(0.45, 0.7));
  const silenceRef = useRef(0);
  const a4Ref = useRef(a4);
  a4Ref.current = a4;
  const onReadingRef = useRef(options.onReading);
  onReadingRef.current = options.onReading;
  const onFrameRef = useRef(options.onFrame);
  onFrameRef.current = options.onFrame;
  const recordRef = useRef(options.record);
  recordRef.current = options.record;
  // Read at stream open in start(); a ref so a value change isn't captured stale.
  const echoCancelRef = useRef(options.echoCancellation);
  echoCancelRef.current = options.echoCancellation;
  // Pre-worklet input gain (see the option). Unlike echoCancellation — a getUserMedia
  // constraint, fixed at stream open — this is a node in our own graph, so it can be
  // retuned on a live mic via setInputGain. The ref holds the value across restarts.
  const inputGainRef = useRef(options.inputGain ?? 1);
  const gainNodeRef = useRef<GainNode | null>(null);
  // The start() in flight, if any: a start() re-entered during the async warm-up joins
  // it instead of opening a second mic (see start). stop() clears it — a Reset/Play that
  // lands mid-warm-up must get a REAL restart, not a no-op that leaves the run with no
  // mic at all (the run would count in, hear nothing, and log every note missing).
  const startingRef = useRef<Promise<boolean> | null>(null);
  // Mic liveness (see micWatchdog.ts): when the worklet stops posting frames the
  // mic has gone deaf without saying so, and the watchdog below revives it.
  const lastFrameRef = useRef(0);
  const graceUntilRef = useRef(0);
  const attemptsRef = useRef(0);
  // Generation counter. start() awaits (mic permission, worklet load); if stop()/unmount
  // lands during those awaits it clears the refs while they're still null, and the awaits
  // then assign a live mic + AudioContext onto a dead component that nothing can ever
  // stop (iOS leaves the orange mic indicator lit for the rest of the session). Every
  // stop() bumps this, so a stale start() can detect it lost the race and release.
  const runRef = useRef(0);

  // Optional take recording (MediaRecorder) for hear-yourself-back playback.
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  // performance.now() the moment recording started, so the live scorer can measure
  // the lead-in (count-in) before beat 0 and have the server skip it when grading.
  const recordStartPerfRef = useRef<number | null>(null);
  const getRecordStartPerf = useCallback(() => recordStartPerfRef.current, []);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const recordingUrlRef = useRef<string | null>(null);
  const setRecording = useCallback((url: string | null) => {
    if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
    recordingUrlRef.current = url;
    setRecordingUrl(url);
  }, []);

  // ~47 analysis frames a second land here, and a fresh reading object in state
  // on every one of them re-rendered the whole tuner 47 times a second even while
  // a held note sat perfectly still. The deadband that stops the needle twitching
  // (tuner/steady.ts) was applied in the views, which is one render too late to
  // prevent any of that — so the STATE goes through it as well: holding the
  // previous object and the previous clarity is what lets React skip the render.
  // onReading/onFrame are deliberately untouched, so the live scorer and the
  // practice drills still see every frame exactly as before.
  const emit = useCallback((r: NoteReading | null, c: number) => {
    setReading((prev) => nextDisplayReading(prev, r));
    setClarity((prev) => nextDisplayClarity(prev, c));
    onReadingRef.current?.(r, c);
  }, []);

  const stop = useCallback(() => {
    runRef.current++; // invalidate any start() still sitting on an await
    // …and let the next start() through: the invalidated one resolves false, and its
    // guard would otherwise still be up when a Reset/Play retry arrives a frame later.
    startingRef.current = null;
    // Finalise any take recording BEFORE releasing the mic; onstop builds the Blob.
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    recorderRef.current = null;
    nodeRef.current?.disconnect();
    nodeRef.current = null;
    gainNodeRef.current?.disconnect();
    gainNodeRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void ctxRef.current?.close();
    ctxRef.current = null;
    engineRef.current = null;
    smootherRef.current.reset();
    euroRef.current.reset();
    silenceRef.current = 0;
    setStatus("idle");
    setReading(null);
    setClarity(0);
  }, []);

  const start = useCallback((): Promise<boolean> => {
    // Re-entrancy guard: callers toggle on `status`, which only flips after the
    // mic-permission await below, and the Tuner/BowCheck Start buttons aren't
    // disabled while requesting. A fast double tap would otherwise open a second
    // mic stream + AudioContext and orphan the first. Join a start already in
    // flight (the caller gets ITS verdict), and report an open mic as live.
    if (startingRef.current) return startingRef.current;
    if (streamRef.current) return Promise.resolve(true);
    const run = ++runRef.current; // this start()'s generation (see runRef)
    const attempt = (async (): Promise<boolean> => {
      setError(null);
      setStatus("requesting");
      try {
        const stream = await getMicStream({
          audio: { echoCancellation: !!echoCancelRef.current, noiseSuppression: false, autoGainControl: false },
        });
        // Stopped/unmounted while the permission prompt was up: stop() already ran against
        // null refs, so assigning now would orphan this mic forever. Release it and bail.
        if (run !== runRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }
        streamRef.current = stream;

        // Start recording the take if requested (and supported).
        setRecording(null);
        recordStartPerfRef.current = null;
        if (recordRef.current && typeof MediaRecorder !== "undefined") {
          try {
            const rec = new MediaRecorder(stream);
            chunksRef.current = [];
            rec.ondataavailable = (e) => {
              if (e.data && e.data.size) chunksRef.current.push(e.data);
            };
            rec.onstop = () => {
              if (!chunksRef.current.length) return;
              const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
              setRecording(URL.createObjectURL(blob));
            };
            rec.start();
            // Stamp the start NOW: the recording's t=0 is ~here, so beat 0 (the top of
            // the piece, after the count-in) sits this far into the take. Used to tell
            // the server how much lead-in to drop before grading.
            recordStartPerfRef.current = performance.now();
            recorderRef.current = rec;
          } catch {
            /* recording unsupported on this device — scoring still works */
          }
        }

        const ctx = new AudioContext();
        if (run !== runRef.current) {
          // stop() already released the stream; this ctx isn't in a ref yet, so close it here.
          void ctx.close();
          return false;
        }
        ctxRef.current = ctx;
        if (ctx.state === "suspended") await ctx.resume();
        if (run !== runRef.current) return false; // stop() owns ctxRef/streamRef now

        await ctx.audioWorklet.addModule("/worklets/pitch-processor.js");
        if (run !== runRef.current) return false;
        // Tell the engine the player's lowest open string so the YIN octave veto
        // sizes its window to reach it — a double bass low E (~41 Hz) sits below
        // what the violin-safe default window can see. Read at mic start; changing
        // instrument mid-run applies on the next start().
        const lowHz = hzFromMidi(useInstrument.getState().instrument.low, a4Ref.current);
        engineRef.current = new PitchEngine(WINDOW, ctx.sampleRate, lowHz);
        setPipelineDelayMs(pitchPipelineDelayMs(ctx.sampleRate));

        const source = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, "pitch-processor");
        node.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
          // Proof of life, before any gating: the worklet posts every hop even in
          // silence, so this timestamp is what tells a quiet room from a dead mic.
          lastFrameRef.current = performance.now();
          attemptsRef.current = 0;
          const engine = engineRef.current;
          if (!engine) return;
          const { samples, rms } = event.data;
          const estimate = rms >= RMS_MIN && samples ? engine.detect(samples) : null;
          // Raw, ungated per-hop stream first — consumers like the bow-control scorer
          // must see scratch/low-clarity frames that the CLARITY_MIN display gate below
          // would otherwise discard (a clarity of 0 here means a loud-but-aperiodic hop).
          onFrameRef.current?.({
            clarity: estimate ? estimate.clarity : 0,
            rms,
            hz: estimate ? estimate.hz : 0,
            voiced: !!estimate && estimate.clarity >= CLARITY_MIN,
            samples,
            sampleRate: ctx.sampleRate,
          });
          if (estimate && estimate.clarity >= CLARITY_MIN) {
            silenceRef.current = 0;
            // A clean tone = the player is practising right now — unless it is the
            // app's own tone bouncing off the room back into the mic, which is the
            // cleanest "note" this engine ever sees. Feed the Studio break-mode
            // clock through the self-sound gate (no-op unless a session is open).
            markPlayingPitched(estimate.hz);
            // Median first (rejects octave jumps / scratches), then One-Euro in
            // semitone space (smooths the steady-state jitter without lagging note
            // changes). Reference A4 in the log transform is arbitrary — it cancels.
            const medHz = smootherRef.current.push(estimate.hz);
            const smoothedMidi = euroRef.current.filter(midiFromHz(medHz, 440), performance.now());
            const smoothedHz = hzFromMidi(smoothedMidi, 440);
            // Same clean-frame stream feeds the Studio's passive listener (a
            // no-op unless a studio session is open — like markPlaying above).
            feedStudioPitch(smoothedHz, a4Ref.current);
            emit(describePitch(smoothedHz, a4Ref.current), estimate.clarity);
          } else if (++silenceRef.current >= SILENCE_FRAMES) {
            smootherRef.current.reset();
            euroRef.current.reset();
            // The note is over. The engine only ever sees loud-enough hops, so
            // without this its octave veto still measures the NEXT note's first
            // frames against a pitch from before the pause.
            engine.reset();
            emit(null, 0);
          }
        };
        // source → gain → worklet. The gain sits INSIDE our graph rather than on the
        // capture constraints, so it normalises the level the worklet thresholds
        // against while leaving the MediaRecorder above (which taps `stream`) raw.
        const gainNode = ctx.createGain();
        gainNode.gain.value = inputGainRef.current;
        source.connect(gainNode);
        gainNode.connect(node);
        gainNodeRef.current = gainNode;
        nodeRef.current = node;
        // Arm the watchdog: frames take a moment to start flowing, and judging the
        // pipeline before then would restart a mic that is merely warming up.
        // Never SHORTEN a grace already in force, though: the watchdog's own
        // restart backs off (graceAfter) once reopening has stopped helping, and
        // it reopens through this very call — resetting to the short grace here
        // meant a mic held by another app was torn down and reopened every
        // second for as long as the view stayed up, indicator flickering, instead
        // of settling to the one try every eight seconds the backoff promises.
        lastFrameRef.current = performance.now();
        graceUntilRef.current = Math.max(graceUntilRef.current, performance.now() + GRACE_MS);
        setStatus("running");
        return true;
      } catch (err) {
        // A superseded attempt reports nothing: whoever bumped the generation
        // (a stop(), or the return-to-foreground heal that abandons a start
        // wedged across the background and issues a fresh one) has already torn
        // this one down, and may have a NEWER start in flight. The stop() below
        // would bump the generation again and discard that newer start's mic on
        // arrival, and the "error" it painted would tell a player whose
        // permission is granted to go and grant it — with nothing to retry
        // until the app is backgrounded and brought back once more.
        if (run !== runRef.current) return false;
        // Tear down FIRST: stop() ends on setStatus("idle"), so setting "error"
        // before it left the status permanently unreachable — and with it the
        // "allow microphone access" hint and the status-gated watchdog that is
        // the only thing that ever retries a failed mic.
        stop();
        setError(err instanceof Error ? err.message : String(err));
        setStatus("error");
        return false;
      } finally {
        // Only the CURRENT generation drops the guard: a stop() already cleared it, and a
        // restart after that stop() owns it now — clearing here would re-open the
        // double-tap hole for that newer start.
        if (run === runRef.current) startingRef.current = null;
      }
    })();
    startingRef.current = attempt;
    return attempt;
  }, [emit, stop]);

  /**
   * One health check: is audio still reaching us, and what does it need? The
   * cheap fixes come first — a `resume()` for a context iOS parked while we were
   * away — and only a mic that stays deaf is torn down and reopened.
   */
  const checkMic = useCallback(async () => {
    const ctx = ctxRef.current;
    const stream = streamRef.current;
    if (!ctx || !stream || startingRef.current) return;
    // Off screen the pipeline is SUPPOSED to be silent, and reopening a mic there
    // is both futile and rude (iOS refuses it; the indicator flickers). Timers are
    // frozen on device anyway, but a hidden browser tab still ticks.
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const track = stream.getAudioTracks()[0];
    const action = micAction({
      now: performance.now(),
      lastFrameAt: lastFrameRef.current,
      graceUntil: graceUntilRef.current,
      ctxState: ctx.state,
      // `muted` here is iOS taking the mic away (a call, another app), not the
      // user muting anything — a muted track delivers silence for ever.
      trackLive: !!track && track.readyState === "live" && !track.muted,
      attempts: attemptsRef.current,
    });
    if (action === "ok" || action === "wait") return;
    attemptsRef.current++;
    graceUntilRef.current = performance.now() + graceAfter(attemptsRef.current);
    if (action === "resume") {
      resumeContext(ctx);
      return;
    }
    // A take in progress is worth more than a fast recovery: reopening the mic
    // stops the MediaRecorder, which would truncate the recording.
    if (recorderRef.current && recorderRef.current.state === "recording") return;
    stop();
    const gen = runRef.current;
    // Reopening needs a session that can actually record, and the old capture has
    // to be gone first. Leaving the metronome screen restores `.playAndRecord`,
    // but if that never ran (or an interruption reset it) the session is still
    // `.ambient` and captures silence however healthy everything else looks.
    await restoreAudioSession();
    // That round-trip is where the view can be left: its unmount stop() finds
    // nothing to release (ours already ran) and clears the interval, so a start()
    // issued now would open a mic into a dead component that nothing can ever
    // stop — the orphan the generation counter exists to prevent, which start()
    // cannot see because it mints a generation of its own. Anyone else's stop()
    // in the gap means the same thing: the restart is no longer wanted.
    if (runRef.current !== gen) return;
    await start();
  }, [start, stop]);

  // Watch a running mic, and pay attention whenever the app comes back on screen —
  // leaving and returning is what breaks it. iOS parks the context or mutes the
  // capture track and says nothing (`status` still reads "running" while the
  // readout sits blank however hard the player bows), and a mic that was opening
  // as the app went away just fails.
  useEffect(() => {
    if (status !== "running" && status !== "error" && status !== "requesting") return;
    // Only a live mic needs polling; a failed or half-open one waits for us to come back.
    const id = status === "running" ? window.setInterval(() => void checkMic(), WATCH_MS) : null;
    // Did the app really go away, or is this a stray event? Only a genuine absence
    // justifies restarting a mic that is merely slow to open: the iOS permission
    // prompt is the app's own screen, and tearing the request down mid-prompt would
    // cancel the very permission being waited on.
    let wasAway = false;
    const left = () => {
      wasAway = true;
    };
    const arrived = () => {
      const away = wasAway;
      wasAway = false;
      // Opening the mic fails outright if the app is on its way off screen, and
      // that failure reads to the player as "the tuner is broken" for as long as
      // the view stays open — quick app-switching is exactly how you hit it. Now
      // that we're back and can record again, simply try once more.
      if (status === "error") {
        void start();
        return;
      }
      // A start that spanned the background never completes on iOS: the
      // AudioContext is built into a session the app no longer holds, and the
      // resume() (with the worklet fetch behind it) simply never settles. The
      // status is then stuck on "requesting" — and because start() hands every
      // later caller that same pending promise, the mic can't be reopened either,
      // so the tool reads as permanently "listening" over a dead readout until the
      // view is left. stop() is what breaks it: it invalidates the wedged attempt
      // and frees the guard, so the retry is a real restart.
      if (status === "requesting") {
        if (!away) return;
        stop();
        void start();
        return;
      }
      // WebKit sometimes revives the pipeline on its own, so hold the watchdog
      // off for a beat rather than reopening a mic that was about to come back.
      graceUntilRef.current = performance.now() + GRACE_MS;
      attemptsRef.current = 0;
      const ctx = ctxRef.current;
      if (ctx) resumeContext(ctx);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") arrived();
      else left();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // On device the webview turns "visible" before iOS hands our audio session
    // back, so a resume there can still be refused; Capacitor's appStateChange
    // IS didBecomeActive, by which point there is a session to resume into.
    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => {
          if (isActive) arrived();
          else left();
        })
      : null;
    return () => {
      if (id !== null) window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
    };
  }, [status, checkMic, start, stop]);

  useEffect(() => stop, [stop]);
  // Revoke the recording URL on unmount.
  useEffect(() => () => setRecording(null), [setRecording]);

  const setInputGain = useCallback((gain: number) => {
    const g = Number.isFinite(gain) && gain > 0 ? gain : 1;
    inputGainRef.current = g;
    const node = gainNodeRef.current;
    const ctx = ctxRef.current;
    if (!node || !ctx) return; // not running: start() will pick it up from the ref
    // Ramp rather than step: a step change in gain is a discontinuity in the signal,
    // and the 4096-sample analysis window straddling it reads as an aperiodic frame —
    // i.e. exactly the "scratch" the bow scorer is looking for.
    node.gain.cancelScheduledValues(ctx.currentTime);
    node.gain.setValueAtTime(node.gain.value, ctx.currentTime);
    node.gain.linearRampToValueAtTime(g, ctx.currentTime + GAIN_RAMP_S);
  }, []);

  return {
    status, reading, clarity, a4, setA4, error, start, stop, recordingUrl,
    pipelineDelayMs, getRecordStartPerf, setInputGain,
  };
}
