/**
 * Make the iOS ring/silent switch actually MUTE the app's audio.
 *
 * Tentacle runs a global `.playAndRecord` session (ios/App/App/AppDelegate.swift) so
 * the mic and playback can coexist — but that category plays THROUGH the silent
 * switch, so without this every tone/click/preview sounds even on silent. There's no
 * single iOS knob to flip (a record-capable session can't also obey the switch), so we
 * gate it ourselves: every Web-Audio output connects to a per-context gain node here
 * instead of straight to `ctx.destination`, and `<audio>` elements register here too.
 * While the phone is on silent (`isSilentMode()`), those gains are held at 0 and the
 * media elements muted, so nothing sounds — yet the mic keeps capturing, so grading,
 * tuning and recording all still work. Off iOS `isSilentMode()` is always false, so the
 * gate is transparent (web/Android are unaffected).
 *
 * The switch has no iOS event, so the silent state is cached and re-read on each
 * play-start (and whenever `refreshSilentGate()` is called, e.g. a screen mount), not
 * polled — that avoids the system-sound probe running on a timer forever.
 */
import { isSilentMode } from "./silentMode.ts";

const gains = new WeakMap<AudioContext, GainNode>();
const liveGains = new Set<GainNode>();
const mediaEls = new Set<HTMLMediaElement>();

let muted = false; // last known silent state (cached; false until first probe)
let probing = false;

/** Apply the cached state to every registered gain / media element. */
function apply(): void {
  const target = muted ? 0 : 1;
  for (const g of liveGains) {
    try {
      // Short ramp so toggling doesn't click; ctx may be closed — guard.
      const ctx = g.context;
      const now = ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setTargetAtTime(target, now, 0.01);
    } catch {
      /* context gone — drop it */
    }
  }
  for (const el of mediaEls) el.muted = muted;
}

/** Re-read the hardware switch and re-apply if it changed (coalesced). */
export function refreshSilentGate(): void {
  if (probing) return;
  probing = true;
  void isSilentMode()
    .then((m) => {
      probing = false;
      if (m !== muted) {
        muted = m;
        apply();
      }
    })
    .catch(() => {
      probing = false;
    });
}

/**
 * The output node to connect audible Web-Audio to **instead of `ctx.destination`** —
 * a per-context gain that the silent switch holds at 0. Re-reads the switch on call
 * (play-start), applying the freshly-read state a moment later.
 */
export function gatedDestination(ctx: AudioContext): AudioNode {
  let g = gains.get(ctx);
  if (!g || g.context !== ctx) {
    g = ctx.createGain();
    g.gain.value = muted ? 0 : 1;
    g.connect(ctx.destination);
    gains.set(ctx, g);
    liveGains.add(g);
  }
  refreshSilentGate();
  return g;
}

/**
 * Mute an `<audio>`/`<video>` element while the phone is on silent (it follows the
 * same `.playAndRecord` session, so it would otherwise play through the switch).
 * Returns a cleanup to unregister on unmount.
 */
export function registerMediaElement(el: HTMLMediaElement): () => void {
  mediaEls.add(el);
  el.muted = muted;
  refreshSilentGate();
  return () => {
    mediaEls.delete(el);
  };
}
