/**
 * One shared output AudioContext for melody/preview playback.
 *
 * iOS (WKWebView/Safari) only lets a handful of AudioContexts exist before new
 * ones come back permanently silent or glitchy — and `close()` is async, so a
 * "create one per press" pattern races the limit. The Listen preview used to
 * `new AudioContext()` on every press and every seek-tap, which is exactly what
 * triggers "the cursor moves but there's no sound" and the broken/garbled output.
 *
 * Instead we keep a single context for the app's lifetime, lazily created and
 * resumed inside a user gesture (the only time mobile browsers allow it). Callers
 * never close it; they just stop their own voices. The mic/analysis paths keep
 * their own input contexts — this is output-only.
 */
let shared: AudioContext | null = null;

type AudioContextCtor = typeof AudioContext;

function ctor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext ??
    null
  );
}

/** The shared context (created on first use). Returns null where Web Audio is absent. */
export function sharedAudioContext(): AudioContext | null {
  if (shared && shared.state !== "closed") return shared;
  const C = ctor();
  if (!C) return null;
  shared = new C();
  return shared;
}

/**
 * Get the shared context and nudge it toward "running". Call this synchronously
 * inside the user's tap so the gesture authorizes playback; the resume is async
 * but the gesture still counts, and downstream scheduling waits for "running".
 */
export function resumeSharedAudio(): AudioContext | null {
  const ctx = sharedAudioContext();
  if (ctx && ctx.state !== "running") void ctx.resume();
  return ctx;
}
