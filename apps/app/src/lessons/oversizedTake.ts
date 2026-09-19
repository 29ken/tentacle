/**
 * What becomes of a lesson recording that is too big to process.
 *
 * The upload refuses anything over MAX_UPLOAD_MB (api/lessons) and so does the
 * server, so an oversized file can never become a transcript. What to do with it
 * turns on where it came from, which is why the rule lives here, out of the view.
 *
 * An IMPORT is still where it came from — Files, Voice Memos, the camera roll — so
 * refusing it costs nothing, and refusing it BEFORE it is saved keeps the one
 * pending slot free: a saved-and-pending file that cannot be processed offers a
 * "Finish" that never works and blocks every later lesson behind it.
 *
 * A CAPTURE — the recorder's own take — exists nowhere else. A lesson cannot be
 * re-recorded, so the take is kept whatever its size: saved and marked pending
 * like any other, with the unfinished-lesson card saying plainly that it is over
 * the limit and offering only Discard. It holds the slot until the player lets it
 * go, which is their call and not this code's. The view used to run the import's
 * refusal on captures too, and a ninety-minute lesson that came out over the cap
 * was dropped on the floor at Stop — and, on the interruption and unmount paths,
 * with no message at all, since the screen it would have gone to was gone. The
 * recorder cannot know the size while it runs (one Blob at stop, no timeslice),
 * so the cap is only ever met at the end, when the only thing left to decide is
 * whether the bytes survive.
 */
import { MAX_UPLOAD_MB } from "../api/lessons.ts";

/** Where a take came from: the recorder in the room, or a file the player already had. */
export type TakeSource = "capture" | "import";

export type TakePlan =
  /** Under the cap: save it, then send it. */
  | "process"
  /** Over the cap and the only copy there is: save it and mark it pending, never send it. */
  | "keep"
  /** Over the cap and still where it came from: refuse it, save nothing. */
  | "refuse";

/** Past the cap the upload can never succeed (api/lessons.tooLargeToProcess, by size). */
export function overCap(sizeBytes: number): boolean {
  return sizeBytes > MAX_UPLOAD_MB * 1024 * 1024;
}

export function planTake(sizeBytes: number, source: TakeSource): TakePlan {
  if (!overCap(sizeBytes)) return "process";
  return source === "capture" ? "keep" : "refuse";
}

export type TakeOutcome =
  /** Send it for a transcript — from the store, or from memory when the store refused. */
  | "send"
  /** Over the cap and safely stored: kept on the device until the player discards it. */
  | "kept"
  /** Over the cap and the store refused it: nothing holds those bytes any more. */
  | "lost";

/**
 * What a take amounts to once the store has answered, given what was planned for
 * it. The plan is decided before the write, the outcome after, and the two are
 * kept apart because the write can fail: IndexedDB refuses a blob over its quota
 * with an abort, and a blob over the upload cap is exactly the size at which iOS
 * quota bites. A take that was to be sent still can be, straight from memory, so
 * a failed write costs it only the retry. A take that was to be KEPT has nothing
 * else — saying "it's kept on this device" over a write that never landed would
 * promise a recording that is not there, with no card to make good on it. The
 * message has to be the loss, and only this function knows the difference.
 */
export function takeOutcome(plan: Exclude<TakePlan, "refuse">, stored: boolean): TakeOutcome {
  if (plan === "process") return "send";
  return stored ? "kept" : "lost";
}

/** Whole megabytes, the unit the limit is quoted in. */
export function wholeMb(sizeBytes: number): number {
  return Math.round(sizeBytes / (1024 * 1024));
}

/**
 * The bitrate a take is assumed to be recorded at, in kbit/s — for warning the
 * player while a long lesson is still running, since the size itself is unknown
 * until Stop (one Blob, no timeslice; see the note above).
 *
 * It is 64 because 64 is what the recorder ASKS for: useLessonRecorder builds its
 * MediaRecorder from lessonRecorderOptions(), whose audioBitsPerSecond is this
 * constant times 1000, so the request and the estimate cannot drift apart — one
 * is defined in terms of the other, and useLessonRecorder.test.ts pins it. The
 * request is there because the platform default is not affordable: an
 * UNREQUESTED take on iOS is 192 kbit/s AAC. WebKit hands the encoder no bitrate
 * from the MediaRecorder side, but the receiver, AudioSampleBufferConverter
 * (Source/WebCore/platform/audio/cocoa), then applies its own
 * defaultOutputBitRate() — 192000 for anything sampled at 44.1 kHz or above, and
 * a WKWebView mic runs at 44.1/48. At 192 the 80 MiB cap is about 58 minutes, an
 * ordinary lesson, and a warning computed at 64 would first appear well after the
 * take had outgrown it. At the requested 64 the cap is close to three hours, the
 * same trade the native video-import path makes when it pins AVEncoderBitRateKey
 * to 64_000 (TentacleViewController.swift) after the AppleM4A preset's stereo
 * 128 blew the cap past about 75 minutes.
 *
 * A platform that ignores the request records at its own rate and this estimate
 * is optimistic by that ratio — the warning is late, not early. That is the one
 * thing a device check can see: a one-minute take on the iPhone should be about
 * 0.5 MB (64 kbit/s); at about 1.4 MB (192 kbit/s) the request is being ignored
 * and this constant must become 192 until it is honoured. The line is advisory
 * either way, and the cap check at Stop is what decides.
 */
export const ASSUMED_TAKE_KBPS = 64;

/** How far into the estimate the warning appears. Late enough that an ordinary
 *  hour-long lesson never sees it, early enough to stop and split before the cap. */
export const NEAR_CAP_FRACTION = 0.9;

/**
 * About how many minutes fit under the cap at the assumed bitrate, rounded DOWN
 * to a multiple of five: the sentence says "about", and a round number that
 * errs short is the honest side of an estimate this rough.
 */
export function estimatedMaxMinutes(): number {
  const seconds = (MAX_UPLOAD_MB * 1024 * 1024 * 8) / (ASSUMED_TAKE_KBPS * 1000);
  return Math.floor(seconds / 60 / 5) * 5;
}

/** Whether a take this far in (seconds) is close enough to the cap to say so. */
export function nearingCap(elapsedS: number): boolean {
  return elapsedS >= NEAR_CAP_FRACTION * estimatedMaxMinutes() * 60;
}
