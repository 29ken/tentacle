/**
 * Make the iOS ring/silent switch actually MUTE the app's audio — live.
 *
 * Tentacle runs a global `.playAndRecord` session (ios/App/App/AppDelegate.swift) so
 * the mic and playback can coexist — but that category plays THROUGH the silent
 * switch, so without this every tone/click/preview sounds even on silent. There's no
 * single iOS knob to flip (a record-capable session can't also obey the switch), so we
 * gate it ourselves: audible Web-Audio connects to a per-context gain node here instead
 * of straight to `ctx.destination`, and `<audio>` elements register here too. While on
 * silent the gains are held at 0 and the media muted — yet the mic keeps capturing, so
 * grading/tuning/recording still work. Off iOS `isSilentMode()` is always false, so the
 * gate is transparent (web/Android unaffected).
 *
 * iOS fires no event when the switch flips, so the only way to react is to re-probe it.
 * While anything is subscribed (a sound screen is open, audio is registered) we poll on
 * a timer and push every change to the gains, media elements AND the on-screen "muted"
 * notes — so flipping the switch live un-mutes/re-mutes and shows/hides the note without
 * a tap. Polling stops once nothing is subscribed, so the silent-probe sound isn't
 * playing forever in the background.
 */
import { isSilentMode } from "./silentMode.ts";

const gains = new WeakMap<AudioContext, GainNode>();
const liveGains = new Set<GainNode>();
const mediaEls = new Set<HTMLMediaElement>();
const subscribers = new Set<(silent: boolean) => void>();

let muted = false; // last known silent state (cached; false until first probe)
let probing = false;
let timer: ReturnType<typeof setInterval> | null = null;
const POLL_MS = 1500;
/** How long to wait before re-reading the switch to confirm a flip TO silent. */
const CONFIRM_MS = 400;

/**
 * Drop gains whose context has closed. A GainNode strongly references its AudioContext,
 * and this Set is strong — so a closed context is pinned in memory until it's swept, and
 * play-along makes a fresh one per run.
 */
function pruneDead(): void {
  for (const g of liveGains) if (g.context.state === "closed") liveGains.delete(g);
}

/** Push the current state to every registered gain / media element. */
function applyAll(): void {
  const target = muted ? 0 : 1;
  pruneDead();
  for (const g of liveGains) {
    try {
      // Short ramp so toggling doesn't click; ctx may be closed — guard.
      const now = g.context.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setTargetAtTime(target, now, 0.01);
    } catch {
      /* context gone — leave it */
    }
  }
  for (const el of mediaEls) el.muted = muted;
}

/**
 * Re-read the switch; on a change, apply to audio and notify subscribers (coalesced).
 *
 * Muting is **confirmed**, un-muting is immediate. The native probe can only infer the
 * switch from timing — it plays a silent clip and asks whether it finished early
 * (ios/App/App/TentacleViewController.swift) — so anything else that makes a system
 * sound finish early reads exactly like "on silent". The big one is a just-resumed app
 * whose audio session iOS hasn't handed back yet: acting on that single reading gags
 * every sound in the app, and since `muted` is cached here it stays gagged. So a flip TO
 * silent has to survive a second look a beat later, while a flip back applies at once —
 * being wrongly audible costs one unexpected sound, being wrongly silent costs the app.
 */
async function probe(): Promise<void> {
  if (probing) return;
  probing = true;
  try {
    let m = await isSilentMode();
    if (m && !muted) {
      await new Promise((r) => setTimeout(r, CONFIRM_MS));
      m = await isSilentMode();
    }
    if (m !== muted) {
      muted = m;
      applyAll();
      for (const fn of subscribers) fn(muted);
    }
  } catch {
    /* probe failed — keep the last known state rather than guessing */
  } finally {
    probing = false;
  }
}

function ensurePolling(): void {
  if (timer || subscribers.size === 0) return;
  void probe(); // probe now so the first reading isn't a full interval away
  timer = setInterval(() => void probe(), POLL_MS);
}

function stopPollingIfIdle(): void {
  if (timer && subscribers.size === 0) {
    clearInterval(timer);
    timer = null;
  }
}

/**
 * Subscribe to the live silent state (true = muted). Calls back immediately with the
 * current value, then on every change while subscribed. Returns an unsubscribe. UI that
 * shows a "muted on silent" note uses this so the note appears/disappears as the switch
 * flips, with no tap needed.
 */
export function subscribeSilent(fn: (silent: boolean) => void): () => void {
  subscribers.add(fn);
  fn(muted);
  ensurePolling();
  return () => {
    subscribers.delete(fn);
    stopPollingIfIdle();
  };
}

/**
 * The output node to connect audible Web-Audio to **instead of `ctx.destination`** —
 * a per-context gain the silent switch holds at 0. Re-probes on call (play-start) so a
 * just-flipped switch is caught even with no UI subscribed.
 */
export function gatedDestination(ctx: AudioContext): AudioNode {
  let g = gains.get(ctx);
  if (!g || g.context !== ctx) {
    // Sweep on the way in as well: applyAll only runs when the ring/silent switch
    // actually changes, which on most devices never happens, so a long session would
    // otherwise accumulate one dead context per run and never let go of any of them.
    pruneDead();
    g = ctx.createGain();
    g.gain.value = muted ? 0 : 1;
    g.connect(ctx.destination);
    gains.set(ctx, g);
    liveGains.add(g);
  }
  void probe();
  return g;
}

/**
 * Mute an `<audio>`/`<video>` element while on silent (it follows the same
 * `.playAndRecord` session, so it would otherwise play through the switch). Polls while
 * mounted so the switch can be flipped mid-playback. Returns a cleanup to unregister.
 */
export function registerMediaElement(el: HTMLMediaElement): () => void {
  mediaEls.add(el);
  el.muted = muted;
  // A media element registers a passive subscriber so the gate keeps polling while it's
  // mounted — that's what makes a mid-playback switch flip take effect either way.
  const sub = (silent: boolean) => {
    el.muted = silent;
  };
  subscribers.add(sub);
  ensurePolling();
  void probe();
  return () => {
    mediaEls.delete(el);
    subscribers.delete(sub);
    stopPollingIfIdle();
  };
}
