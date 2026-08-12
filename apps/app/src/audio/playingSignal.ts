/**
 * App-wide "the user is currently producing a pitched tone" signal.
 *
 * A module singleton (no React, no store) so the low-level audio code can mark
 * activity without knowing anything about the Studio. Two producers:
 *   • usePitch marks every *voiced* frame (clarity ≥ gate) — so any tool that
 *     grades pitch (tuner, scales, karaoke, bow control) feeds it for free.
 *   • the Studio's lobby mic monitor (useMicRms) marks loud frames while no tool
 *     is open, so playing in the studio between activities still counts.
 *
 * The Studio break-mode detector (useStudioTicker) reads `msSincePlaying()` each
 * tick: once the player has been silent past the break threshold the practice
 * clock pauses. Timestamps are `performance.now()` (monotonic), so this is
 * immune to wall-clock changes.
 *
 * Both producers listen through a microphone in a room the app is also playing
 * INTO, so "the user is producing a tone" has to exclude the app's own voice —
 * see the self-sound gate below.
 */

let lastPlayingAt = 0; // performance.now() of the most recent "playing" frame; 0 = never

/* --- The app hearing itself ----------------------------------------------
   Anything the app sounds through the speaker comes straight back in the mic,
   and a synthesized tone is the *cleanest* note the pitch engine will ever see:
   dead in tune, perfectly steady, endless. Left ungated, a reference drone
   someone forgot to switch off bills practice all evening.

   Two shapes of app audio, gated differently, because the player's relationship
   to them differs:

     • a single known pitch (the tuner's reference drone) — you are meant to play
       ALONG with it, so silencing the mic wholesale would stop counting the very
       tuning you came to do. Instead we drop only what sounds like the drone
       itself; a string being tuned is, by definition, not yet on that pitch;
     • anything complex (the "Listen" melody preview) — that one you sit and
       listen to, so while it sounds nothing from the mic counts.

   Deliberately NOT gated: the metronome and the accompaniment track, which sound
   *while you play*. The metronome's own click is handled where it belongs, by
   echo cancellation on the loudness monitor (useStudioPlayingMonitor). */

/** How close to the app's own tone a frame must be to read as the app hearing
 *  itself. Wide enough to cover a drone smeared by the room, narrow enough that
 *  a string still being tuned reads as a person playing. */
const SELF_TONE_CENTS = 40;

let appToneHz: number | null = null; // a single pitch the app is sounding
let appComplexAudio = false; // the app is sounding something with many pitches

/** The app started/stopped a single-pitch tone (the tuner drone). */
export function setAppTone(hz: number | null): void {
  appToneHz = hz != null && hz > 0 ? hz : null;
}

/** The app started/stopped audio with no single pitch to compare against. */
export function setAppComplexAudio(on: boolean): void {
  appComplexAudio = on;
}

/** Would a voiced frame at `hz` just be the app hearing its own output? */
export function isAppSound(hz: number): boolean {
  if (appComplexAudio) return true;
  if (appToneHz == null || !(hz > 0)) return false;
  return Math.abs(1200 * Math.log2(hz / appToneHz)) <= SELF_TONE_CENTS;
}

/** Clear every self-sound gate — for teardown and for test isolation. */
export function resetAppSound(): void {
  appToneHz = null;
  appComplexAudio = false;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/** Record that the user is producing sound right now (idempotent, monotonic). */
export function markPlaying(at: number = nowMs()): void {
  if (at > lastPlayingAt) lastPlayingAt = at;
}

/** Mark a *pitched* frame — the same thing, unless that pitch is the app's own
 *  output coming back through the mic, which is nobody practising. */
export function markPlayingPitched(hz: number, at: number = nowMs()): void {
  if (!isAppSound(hz)) markPlaying(at);
}

/** Milliseconds since the last `markPlaying`; Infinity if it has never fired. */
export function msSincePlaying(at: number = nowMs()): number {
  if (lastPlayingAt === 0) return Infinity;
  return Math.max(0, at - lastPlayingAt);
}

/** Forget the last activity — used when a Studio session ends, so a new session
 *  starts "silent" rather than inheriting the previous run's timestamp. */
export function resetPlaying(): void {
  lastPlayingAt = 0;
}
