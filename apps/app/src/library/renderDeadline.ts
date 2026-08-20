/**
 * The reader's guarantee that a pdf.js await eventually ENDS.
 *
 * WHY THIS EXISTS — the failure it was written for. Every mechanism in `PdfReader` assumes a
 * render eventually SETTLES, resolving or rejecting. A render that does neither is the worst
 * state the reader can reach, because each of its safety nets is the thing that traps it:
 *
 *  - the page stays in `inFlightRef`, so `renderPlan` answers "skip" for it for ever;
 *  - reconcile's self-heal deliberately EXEMPTS in-flight pages — un-claiming one would start a
 *    second concurrent render of the same page, which pdf.js paints white — so the one pass that
 *    repairs every other kind of stuck page steps over this one;
 *  - it holds its page's `queue` chain, and that is the same chain THUMBNAILS are produced on,
 *    so the filmstrip starves behind it;
 *  - `prerenderQuiet` waits on `inFlightRef.size > 0`, so the background walk stops too.
 *
 * The result is a score that is blank from one page onward — no error, no tiles, no way back —
 * which is exactly what was reported on a 28-page scan ("blank from 16-17, even the small
 * preview"). Reproduced by making renders never settle from page 3: pages 1-2 drew, everything
 * after was blank for ever and the strip showed not one tile. See
 * `src/dev/probeReadForward.mjs`.
 *
 * And it is reachable in the real world, not just under fault injection: pdf.js does its work in
 * a Web Worker, and a worker the engine tears down under memory pressure takes every outstanding
 * round-trip with it, silently — there is no rejection to catch. `getPage` hangs exactly the same
 * way, which is why callers deadline both awaits and not just the render.
 *
 * Pure and separate from the component for this codebase's usual reason: there is no jsdom, so a
 * React component cannot be tested at all, and the part that decides whether a stuck reader ever
 * comes back should not be the untestable part.
 */

/**
 * How long any single pdf.js await may take before the reader gives up on it.
 *
 * Chosen to be unreachable by a working render and short enough to recover a reading session: a
 * cold JPEG2000 page measures ~0.5-1s on the devices this ships to, and `MAX_CANVAS_PX` bounds
 * the worst single canvas, so twenty seconds is 20-40x the slowest honest case. Overshooting
 * costs a longer blank before recovery; undershooting would abandon renders that were going to
 * finish, which is worse than waiting — a page that arrives late still arrives.
 */
export const RENDER_DEADLINE_MS = 20_000;

/** The error a deadline raises. Named so a catch can tell it from a cancellation. */
export class RenderTimeout extends Error {
  constructor(what: string) {
    super(`timed out waiting for ${what}`);
    this.name = "RenderTimeout";
  }
}

/** Is this the deadline firing, rather than an ordinary failure? */
export const isRenderTimeout = (e: unknown): boolean =>
  e instanceof Error && e.name === "RenderTimeout";

/**
 * Await a promise, but never for ever.
 *
 * The underlying promise is NOT cancelled by this — a promise nobody will ever settle has
 * nothing to cancel — so `onTimeout` is where a cancellable pdf.js task gets told to stop.
 * What this guarantees is only that the CALLER stops waiting, which is all the reader needs:
 * its `finally` then frees the canvas and drops the claim, and everything that was blocked
 * behind that claim starts moving again.
 *
 * A timeout is deliberately reported as an ordinary render failure by its callers, and that is
 * what makes the recovery complete rather than cosmetic: `noteRenderFailure` re-decodes the
 * document once, and a re-decode builds a NEW worker — so the reader comes back from precisely
 * the condition that broke it.
 *
 * `timers` is injectable so the behaviour can be tested without waiting twenty seconds.
 */
export function withDeadline<T>(
  p: PromiseLike<T>,
  ms: number,
  what: string,
  onTimeout?: () => void,
  timers: {
    set: (fn: () => void, ms: number) => number;
    clear: (id: number) => void;
  } = {
    set: (fn, delay) => window.setTimeout(fn, delay),
    clear: (id) => window.clearTimeout(id),
  },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = timers.set(() => {
      try {
        onTimeout?.();
      } catch {
        /* best effort — the point is to stop waiting, not to succeed at cancelling */
      }
      reject(new RenderTimeout(what));
    }, ms);
    p.then(
      (v) => {
        timers.clear(timer);
        resolve(v);
      },
      (e: unknown) => {
        timers.clear(timer);
        reject(e as Error);
      },
    );
  });
}
