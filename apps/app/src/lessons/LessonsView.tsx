/**
 * Lessons — record (or import) a music lesson, get a transcript + AI summary,
 * and browse every past lesson. Standalone: results are stored locally and not
 * (yet) folded into the Student Model.
 *
 * Reached as a full-screen tool from the Studio tab. Internal states: the list,
 * a live recording, a processing spinner, and a selected lesson's detail.
 */
import { useEffect, useRef, useState } from "react";
import { MAX_UPLOAD_MB, processLesson, type LessonError, type LessonProgress } from "../api/lessons.ts";
import {
  lessonFromResult,
  MAX_LESSON_LANGS,
  newLessonId,
  useLessons,
  type Lesson,
} from "../state/lessons.ts";
import { useStudentEvents } from "../state/useStudentEvents.ts";
import { nextCommitment } from "../student/eventDates.ts";
import { deleteLessonAudio, loadLessonAudio, saveLessonAudio } from "../state/lessonAudio.ts";
import { useLessonRecorder } from "./useLessonRecorder.ts";
import { LessonDetail } from "./LessonDetail.tsx";
import { usePendingShare } from "../state/usePendingShare.ts";
import { pickVideoAudio, videoImportAvailable } from "./videoImport.ts";
import { runSharedLesson } from "./sharedLesson.ts";
import { needsEnglishOnlyNote } from "./englishOnlyNotice.ts";
import {
  estimatedMaxMinutes,
  nearingCap,
  overCap,
  planTake,
  takeOutcome,
  wholeMb,
  type TakeSource,
} from "./oversizedTake.ts";
import { LOCALES, appLocale, tf, useLocale, useTf } from "../i18n.ts";

function fmtClock(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

const ERROR_MESSAGE: Record<LessonError, string> = {
  "signed-out": "Sign in to process lessons — the transcript and summary are made on the server.",
  unconfigured: "Lesson transcription isn't set up on this server yet (missing API key).",
  "too-large":
    "That file is too big to upload — video files usually are, because the video track counts too. Import the audio by itself (a voice memo works), or record the lesson in the app.",
  "timed-out":
    "This lesson took too long to process and timed out. It may be very long, or the server's transcription service may be unreachable — try a shorter clip, or check the server.",
  busy: "The server can't take this lesson right now — your recording is kept on this device, so you can finish it later.",
  failed: "Couldn't process that lesson. Check your connection and try again.",
};

/** The recorder's own take came out over the upload cap: kept, not sent. Said the
 *  same way on the Stop banner and on the unfinished-lesson card. */
function oversizedKeptMessage(sizeBytes: number): string {
  return tf(
    "This recording is {mb} MB, over the {max} MB limit, so it can't be sent for a transcript. It's kept on this device until you discard it.",
    { mb: wholeMb(sizeBytes), max: MAX_UPLOAD_MB },
  );
}

/** The recorder's own take came out over the cap AND the store refused it: there is
 *  no marker and no card to come, so the banner has to carry the loss itself. */
function oversizedLostMessage(sizeBytes: number): string {
  return tf(
    "This recording is {mb} MB, over the {max} MB limit, so it can't be sent for a transcript — and it couldn't be saved on this device (storage is full or unavailable), so it is lost.",
    { mb: wholeMb(sizeBytes), max: MAX_UPLOAD_MB },
  );
}

/** Languages a lesson can be declared in — native names so each teacher spots
 *  theirs instantly. ISO-639-1 codes matching Gladia's language set. */
const LESSON_LANGS: ReadonlyArray<{ code: string; label: string }> = [
  { code: "en", label: "English" },
  { code: "ko", label: "한국어" },
  { code: "zh", label: "中文" },
  { code: "ja", label: "日本語" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "it", label: "Italiano" },
  { code: "pt", label: "Português" },
  { code: "ru", label: "Русский" },
];

const STAGE_LABEL: Record<string, string> = {
  loading: "Reading the video…",
  extracting: "Extracting the audio…",
  uploading: "Uploading…",
  transcribing: "Transcribing…",
  summarizing: "Writing the summary…",
  done: "Done",
};

/**
 * Processing progress — the percentage and stage are REAL, reported by the
 * server as the job runs (submit → poll). The elapsed timer is local. The bar
 * updates each poll (~2s); a gentle CSS transition smooths it between updates.
 */
function ProcessingProgress({ progress }: { progress: LessonProgress | null }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
    return () => window.clearInterval(id);
  }, []);

  const pct = progress ? Math.max(0, Math.min(100, Math.round(progress.progress))) : 0;
  const stage = progress ? (STAGE_LABEL[progress.stage] ?? "Processing…") : "Uploading…";

  return (
    <div style={{ display: "grid", placeItems: "center", gap: 14, padding: "40px 0", width: "100%" }}>
      <span className="spinner" aria-hidden="true" />
      <div style={{ width: "min(340px, 80%)", display: "grid", gap: 6 }}>
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${Math.max(3, pct)}%` }} />
        </span>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem" }}>
          <span className="hint" style={{ margin: 0 }}>{stage}</span>
          <span className="mono hint" style={{ margin: 0 }}>
            {pct}% · {fmtClock(Math.floor(elapsed))}
          </span>
        </div>
      </div>
      <p className="hint" style={{ margin: 0, textAlign: "center", maxWidth: 320 }}>
        A longer lesson takes longer — you can leave this screen open.
      </p>
    </div>
  );
}

/**
 * Where a lesson actually goes, said plainly, before anything is recorded.
 *
 * A lesson is not a practice take. It records a SECOND PERSON — the teacher, and in a school
 * setting often a child — and the audio does not stay on the phone: it is uploaded to Tentacle's
 * server, sent to a transcription provider, and the resulting transcript is sent to an AI
 * provider to be summarised. Nothing is redacted on the way. The person who taps Record is the
 * only one who ever sees a screen about it, so the least this can do is say what happens and
 * name who receives it.
 *
 * Truthful rather than reassuring: it claims no retention limit, because Tentacle sets none at
 * the providers, and promises no deletion it cannot perform.
 */
function ProcessingNotice() {
  // Subscribed, not read once: the language can change under an open screen and
  // the line must appear or go with it.
  const locale = useLocale((s) => s.locale);
  return (
    <div
      style={{
        border: "1px solid var(--rule, #d8d8d8)",
        borderRadius: 10,
        padding: 12,
        display: "grid",
        gap: 6,
      }}
    >
      {needsEnglishOnlyNote(locale) && (
        // Above the English, in the reader's language: the notice below and the
        // consent sentence under it are legal text the dictionaries keep as the
        // English source until reviewed copy exists (see englishOnlyNotice.ts), and
        // this is the one line that can tell them so.
        <p className="hint" style={{ margin: 0, fontStyle: "italic" }}>
          This notice is currently available in English only.
        </p>
      )}
      <strong style={{ fontSize: "0.875rem" }}>Where this recording goes</strong>
      <ul className="hint" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
        <li>
          The audio is uploaded to Tentacle&rsquo;s server and sent to a speech-to-text provider
          (Gladia) to be transcribed. Tentacle does not keep the audio itself.
        </li>
        <li>
          The transcript — every word spoken in the lesson — is then sent to an AI provider
          (Google Gemini or Anthropic Claude) to write the summary and practice list.
        </li>
        <li>
          Both are companies outside Tentacle, and the processing may happen outside your
          country. They hold and delete data under their own policies, not Tentacle&rsquo;s, and
          nothing is edited or bleeped out first.
        </li>
        <li>
          Tentacle&rsquo;s server keeps the transcript with the job for about a day so it can be
          delivered and paid for, then drops it.
        </li>
        <li>
          The finished lesson, its transcript and the recording itself are stored on this device
          under your account; deleting the lesson deletes all three here.
        </li>
      </ul>
    </div>
  );
}

/**
 * Lesson-day awareness: on the day itself, a nudge to record (the recorder is
 * useless if you forget it exists at 4pm on Tuesday); in the run-up, what's
 * still owed from the last lesson.
 *
 * Silent when no weekly lesson is declared, and silent when the homework is
 * already done — this should feel like a reminder, not a scold.
 */
function LessonDayNote({ lessons }: { lessons: Lesson[] }) {
  const events = useStudentEvents((s) => s.events);
  const lesson = nextCommitment(events);
  if (!lesson || lesson.days > 2) return null;

  const latest = lessons[0];
  const total = latest?.summary.practice_checklist.length ?? 0;
  const done = latest?.homeworkDone?.length ?? 0;
  const outstanding = Math.max(0, total - done);
  const when = lesson.days === 0 ? "today" : lesson.days === 1 ? "tomorrow" : `in ${lesson.days} days`;

  return (
    <p
      className="hint"
      style={{ margin: "0 0 10px", fontWeight: 600 }}
      data-testid="lesson-day-note"
    >
      🎓 {lesson.event.title} is {when}
      {lesson.days === 0 ? " — record it so nothing gets lost." : ""}
      {outstanding > 0 ? ` · ${outstanding} homework item${outstanding === 1 ? "" : "s"} left` : ""}
    </p>
  );
}

export function LessonsView() {
  const lessons = useLessons((s) => s.lessons);
  const add = useLessons((s) => s.add);
  const langs = useLessons((s) => s.langs);
  const setLangs = useLessons((s) => s.setLangs);
  // A recording captured earlier whose transcript never arrived — survives a
  // reload, so a lesson lost to a crash is still recoverable next launch.
  const pending = useLessons((s) => s.pending);
  const setPending = useLessons((s) => s.setPending);
  // Null until this account has been told where lesson audio goes and confirmed that
  // everyone in the room agreed to it. Nothing may be uploaded before then.
  const processingAcceptedAt = useLessons((s) => s.processingAcceptedAt);
  const acceptProcessing = useLessons((s) => s.acceptProcessing);
  /** The tick in the first-use gate. Session-only: it is the ACCEPTANCE that persists. */
  const [agreed, setAgreed] = useState(false);
  // The app language the student reads in — the summary is written in it, no matter
  // what language the teacher taught in (transcription still follows `langs`).
  const locale = useLocale((s) => s.locale);
  const localeName = LOCALES.find((l) => l.code === locale)?.name ?? "English";
  // Shadows the module `tf` for everything this component RENDERS (the cap warning,
  // the card's "Recorded {when}."): the hook re-renders on a locale change and again
  // when that locale's dictionary lands, which the module function cannot. The
  // helpers above the component keep the module one — they build a banner at event
  // time, not during a render.
  const tf = useTf();
  // A take that ended without anyone asking — a phone call or Siri taking the audio
  // session, or this view being unmounted mid-recording by Back / the edge swipe. It
  // is saved rather than transcribed on the spot: the screen may already be gone, and
  // the unfinished-lesson card below picks it up here or on the next launch. Losing a
  // lesson is the one failure this feature cannot recover from — which is also why
  // it is a "capture" to preserve(): over the upload cap it is kept, never refused.
  const recorder = useLessonRecorder({
    onCaptured: (audio, ext) => void preserve(audio, ext, "capture"),
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  // Between the tap on "Stop & process" and the recorder handing the take back there
  // is a real gap — the whole recording arrives in one last chunk. `processing` is
  // still false through it, so without this the button stays live and a second tap
  // ingests the same take a second time (two uploads, two lessons).
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<LessonProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The language step shown after tapping Record/Import, before the lesson starts.
  const [setup, setSetup] = useState<"record" | "import" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Synchronous on purpose — an async check raced React and could leave the
  // "Import video" button hidden on devices that support it (see videoImport).
  const nativeVideo = videoImportAvailable();

  const selected = lessons.find((l) => l.id === selectedId) ?? null;

  // A pending recording the upload can never take: the recorder's own take that
  // came out over the cap (lessons/oversizedTake). The card says so and offers only
  // Discard — "Finish processing" would fail every time it was tapped. An older
  // marker with no size reads as sendable; the upload's own check catches it.
  const pendingOverCap = pending !== null && overCap(pending.sizeBytes);

  // "3 Aug, 16:20" — undefined for an older marker with no timestamp.
  const pendingWhen = pending?.createdAt
    ? new Date(pending.createdAt).toLocaleString(appLocale(), {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  /**
   * Transcribe a recording that is ALREADY saved in IndexedDB under `id`.
   *
   * Split out from ingest() so a failed lesson can be retried from the stored
   * blob instead of being lost: the audio is written first and only cleared once
   * a Lesson exists, so every failure below is recoverable.
   */
  async function transcribeSaved(id: string, audio: Blob, ext: string) {
    setError(null);
    setProgress(null);
    setProcessing(true);
    try {
      // processLesson returns a tagged outcome for EXPECTED failures, but it can still
      // reject (the Keychain read, or a non-JSON body from a proxy error page). Without
      // this, setProcessing(false) never ran and the user was stuck on the spinner
      // forever with no error and no retry.
      const outcome = await processLesson(audio, `lesson.${ext}`, setProgress, langs, locale);
      if (!outcome.ok) {
        setError(
          outcome.detail
            ? `${ERROR_MESSAGE[outcome.error]} (${outcome.detail})`
            : ERROR_MESSAGE[outcome.error],
        );
        return; // the recording stays saved + pending, so Try again has something to use
      }
      // The audio is already stored under this id, so the Lesson adopts it —
      // nothing is re-keyed and the detail view can replay it immediately.
      const lesson = lessonFromResult(outcome.result, "", new Date().toISOString(), id);
      add(lesson);
      setPending(null); // it's a Lesson now; the recording is no longer owed a transcript
      setSelectedId(lesson.id);
    } catch (e) {
      setError(`${ERROR_MESSAGE.failed} (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      setProcessing(false);
    }
  }

  /**
   * Put a recording somewhere durable and mark it as owed a transcript.
   *
   * The pending marker is what the "You have an unfinished lesson" card below reads,
   * so a take that reaches here is offered back on this screen and on every later
   * launch — nothing is left resting in memory.
   *
   * Resolves to the id to transcribe, or null when there is nothing to send: an
   * oversized IMPORT, refused before it is saved, or an oversized CAPTURE, which is
   * saved and marked pending but can never be uploaded (see lessons/oversizedTake
   * for why the two differ — one has another copy, the other is the only one).
   */
  async function preserve(audio: Blob, ext: string, source: TakeSource): Promise<string | null> {
    // Size first. An oversized file is refused by the upload (api/lessons) and by
    // the server, so saving an import here would park an unprocessable file in the
    // one pending slot: its "Finish" could never work, and Record/Import stay
    // blocked until it is discarded. Refuse it now instead — the file is still
    // where it came from. A capture goes on to be saved regardless.
    const plan = planTake(audio.size, source);
    if (plan === "refuse") {
      setError(`${ERROR_MESSAGE["too-large"]} (this file is ${wholeMb(audio.size)} MB; the limit is ${MAX_UPLOAD_MB} MB)`);
      return null;
    }
    const id = newLessonId();
    // Whether the marker below was actually written. A capture over the cap has
    // nowhere else to go, so what it is told afterwards turns on this, not on the
    // plan alone (lessons/oversizedTake.takeOutcome).
    let stored = false;
    try {
      await saveLessonAudio(id, audio);
      // There is one pending slot, and its marker is the ONLY reference to the blob:
      // retryPending/discardPending both read the CURRENT marker and nothing sweeps
      // the audio store. So a marker overwritten here strands its recording in
      // IndexedDB for ever — unrecoverable AND unerasable, up to 80 MB a time. The
      // Record/Import buttons refuse to start a second lesson while one is
      // unfinished; a file shared into the app arrives without passing them, which
      // is the path that still needs this.
      const outgoing = useLessons.getState().pending;
      if (outgoing && outgoing.id !== id) void deleteLessonAudio(outgoing.id);
      setPending({
        id,
        ext,
        mime: audio.type,
        createdAt: new Date().toISOString(),
        sizeBytes: audio.size,
      });
      stored = true;
    } catch {
      /* storage unavailable (private mode, quota) — a take under the cap is still
         sent, straight from memory; we just can't offer a retry afterwards. */
    }
    const outcome = takeOutcome(plan, stored);
    if (outcome === "send") return id;
    // Over the cap, so that is as far as it goes either way. Kept: the card below
    // says why and offers Discard, and this banner is for the Stop tap, which
    // expects an answer now. Lost: the store refused the blob — quota is the usual
    // reason, and a blob this size is where it bites — so there is no marker and no
    // card, and the banner is the only place the loss can be told; saying it was
    // kept would promise a recording that is not there. On the interruption and
    // unmount paths the screen may already be gone and this is a no-op — the card
    // is the message there, when there is one.
    setError(outcome === "kept" ? oversizedKeptMessage(audio.size) : oversizedLostMessage(audio.size));
    return null;
  }

  async function ingest(audio: Blob, ext: string, source: TakeSource) {
    // Save the recording BEFORE anything that can fail. A lesson cannot be
    // re-recorded, so the bytes must survive a dropped connection, a quota 429,
    // an expired key, or iOS killing the app mid-upload. Awaited on purpose:
    // starting the upload before the write lands would reintroduce the race.
    const id = await preserve(audio, ext, source);
    if (id === null) return; // too big to send — refused, or kept unsent
    await transcribeSaved(id, audio, ext);
  }

  /** Re-run transcription for the pending recording, read back from IndexedDB. */
  async function retryPending() {
    if (!pending || processing) return;
    const audio = await loadLessonAudio(pending.id);
    if (!audio) {
      // The blob is gone (storage cleared / different device) — drop the marker
      // rather than leaving a Try again button that can never work.
      setPending(null);
      setError("That recording is no longer on this device.");
      return;
    }
    await transcribeSaved(pending.id, audio, pending.ext);
  }

  /** Give up on the pending recording and reclaim its space. */
  async function discardPending() {
    if (!pending) return;
    await deleteLessonAudio(pending.id);
    setPending(null);
    setError(null);
  }

  /** Nothing may start until the first-use question has an answer. */
  const blockedUntilAgreed = processingAcceptedAt === null && !agreed;

  /**
   * Start a lesson, recording the acceptance on the way through.
   *
   * The acceptance is written HERE rather than when the box is ticked: ticking is not
   * consent until they act on it, and a tick they then cancelled must not count.
   */
  const proceed = (run: () => void): void => {
    acceptProcessing();
    setAgreed(false);
    run();
  };

  async function stopAndProcess() {
    if (stopping) return;
    setStopping(true);
    try {
      const blob = await recorder.stop();
      if (blob) {
        await ingest(blob, recorder.ext, "capture");
        return;
      }
      // Nothing came back — but that is two different situations. If the take was
      // interrupted (a phone call took the audio session), `onCaptured` already saved
      // it and this Stop is just tidying up: telling the player nothing was recorded
      // would be a lie about a lesson that is sitting right below them. Read the store
      // rather than the subscribed value, which may not have re-rendered yet.
      if (useLessons.getState().pending) {
        setError("That recording was interrupted — it's saved below, ready to finish.");
        return;
      }
      setError("Nothing was recorded — check microphone access.");
    } finally {
      setStopping(false);
    }
  }

  // Toggle a declared lesson language. Auto = empty selection; at the cap the
  // oldest pick rolls off so switching languages never needs a deselect first.
  function toggleLang(code: string) {
    if (langs.includes(code)) setLangs(langs.filter((c) => c !== code));
    else if (langs.length < MAX_LESSON_LANGS) setLangs([...langs, code]);
    else setLangs([...langs.slice(1), code]);
  }

  // Native iOS path: pick a video from Photos and extract just its audio track
  // on-device (a multi-GB video becomes a small .m4a), then feed the normal
  // upload. The first progress event doubles as "a video was actually picked",
  // so the spinner never covers the picker itself.
  async function importVideo() {
    setError(null);
    try {
      const audio = await pickVideoAudio((p) => {
        setProcessing(true);
        setProgress(p);
      });
      if (audio === "cancelled" || !audio) {
        setProcessing(false);
        return;
      }
      await ingest(audio, "m4a", "import");
    } catch (e) {
      setProcessing(false);
      setError(
        `Couldn't get the audio out of that video. (${e instanceof Error ? e.message : String(e)})`,
      );
    }
  }

  // A file shared into the app (Voice Memos / Files / Photos — see useSharedImport)
  // arrives here as a pending share; import it as a lesson, then clear it.
  //
  // This path never passes the setup screen, so it is the one way audio could reach the
  // providers with the first-use question unanswered. When it has no answer yet the file is
  // SAVED but not sent: it becomes a pending recording, and the unfinished-lesson card below
  // asks the question before anything is uploaded.
  //
  // Saved rather than held in memory, because by the time we see it the iOS Inbox copy has
  // already been deleted (state/useSharedImport) — this File is the only one left, and a Back
  // tap while it sat in component state would have destroyed a lesson. Same rule as the
  // recorder: get it onto disk first, ask questions second.
  //
  // It is also the one way into the single pending slot that never passes the Record and
  // Import buttons, which are disabled while a lesson is unfinished. Without the same
  // refusal here, sharing an unrelated clip in on the way home deleted the lesson recorded
  // an hour earlier — preserve() mints a new id, so the outgoing marker's audio is dropped
  // from IndexedDB and the marker itself overwritten — with nothing asked and no way back.
  // So a share waits its turn instead: it stays in the share store (see lessons/sharedLesson
  // for why holding it is the safe half of the trade), and freeing the slot below re-runs
  // this effect and starts it, which is the only thing that can — a share has no button.
  const sharedFile = usePendingShare((s) => s.file);
  const clearShare = usePendingShare((s) => s.set);
  useEffect(() => {
    if (!sharedFile) return;
    runSharedLesson(
      sharedFile,
      {
        pending: pending !== null,
        processingAccepted: useLessons.getState().processingAcceptedAt !== null,
      },
      {
        consume: () => clearShare(null),
        save: (file, ext) => void preserve(file, ext, "import"),
        process: (file, ext) => void ingest(file, ext, "import"),
        hold: setError,
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ingest/clearShare stable
  }, [sharedFile, pending]);

  if (selected) {
    return <LessonDetail lesson={selected} onBack={() => setSelectedId(null)} />;
  }

  if (processing) {
    return <ProcessingProgress progress={progress} />;
  }

  if (recorder.status === "recording") {
    return (
      <div style={{ display: "grid", placeItems: "center", gap: 16, padding: "40px 0" }}>
        <span className="rec-dot" aria-hidden="true" style={{
          width: 16, height: 16, borderRadius: "50%", background: "var(--danger, #e5484d)",
        }} />
        <p className="mono" style={{ margin: 0, fontSize: "2rem" }}>{fmtClock(recorder.elapsedS)}</p>
        <p className="hint" style={{ margin: 0 }}>Recording the lesson…</p>
        {nearingCap(recorder.elapsedS) && (
          // Advisory, and only that: the recorder cannot know the take's size
          // until Stop (one Blob, no timeslice), so this is the elapsed time
          // against the bitrate the recorder asked for
          // (oversizedTake.ASSUMED_TAKE_KBPS, which is also the request). The
          // take goes on; the player now knows to stop and start a second one
          // while there is still room, rather than learn at Stop that a
          // three-hour lesson can never be sent.
          <p className="hint" style={{ margin: 0, textAlign: "center" }}>
            {tf("Takes over about {minutes} minutes may be too big to save", {
              minutes: estimatedMaxMinutes(),
            })}
          </p>
        )}
        <button className="primary" disabled={stopping} onClick={stopAndProcess}>
          Stop &amp; process
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="feed-section">
        <div className="feed-section-head">
          <h2>Lessons</h2>
        </div>
        <p className="hint" style={{ margin: "0 0 10px" }}>
          Record your lesson — or import one as a video or audio file — and Tentacle
          transcribes it and writes a summary: key topics, teacher feedback, and homework.
          Play the recording back and tap any line to jump to that moment. Recording captures
          your teacher's voice, so get their OK first.
        </p>
        <LessonDayNote lessons={lessons} />
        {setup === null ? (
          // One unfinished lesson at a time. Starting a second one replaced the
          // pending marker, and the marker is the only thing that knows where the
          // first recording is — so the lesson the student could not re-record was
          // destroyed by a tap that said nothing. Ask them to finish or discard it
          // instead; both are one tap away on the card below.
          <>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="primary" disabled={!!pending} onClick={() => setSetup("record")}>
                Record a lesson
              </button>
              <button className="chip" disabled={!!pending} onClick={() => setSetup("import")}>
                Import a lesson
              </button>
            </div>
            {pending && (
              <p className="hint" style={{ margin: "8px 0 0" }}>
                There&rsquo;s room for one unfinished lesson at a time — finish or discard the
                one below first.
              </p>
            )}
          </>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>
              {setup === "record" ? "Record a lesson" : "Import a lesson"}
            </p>
            <p className="hint" style={{ margin: 0 }}>
              What language(s) is the lesson in? Pick up to {MAX_LESSON_LANGS} if your teacher
              mixes languages — telling the transcriber what to listen for makes mixed-language
              lessons far more accurate.
            </p>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                className={`chip${langs.length === 0 ? " chip-active" : ""}`}
                onClick={() => setLangs([])}
              >
                Auto
              </button>
              {LESSON_LANGS.map(({ code, label }) => (
                <button
                  key={code}
                  className={`chip${langs.includes(code) ? " chip-active" : ""}`}
                  onClick={() => toggleLang(code)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="hint" style={{ margin: 0 }}>
              Your summary is written in {localeName} — the language you set in Tentacle —
              even if the lesson is taught in another. Change it in Settings → Language.
            </p>

            <ProcessingNotice />
            {processingAcceptedAt === null && (
              // The FIRST lesson on this account stops for an answer. Recording a lesson
              // captures someone else's voice and sends it to companies they have never
              // heard of, and in many places all parties must agree to being recorded —
              // which is a question only the person in the room can answer.
              <label
                style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: "0.875rem" }}
              >
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span>
                  Everyone being recorded — your teacher included — has agreed to this lesson
                  being recorded, uploaded and transcribed. If anyone is under 18, their
                  parent or guardian has agreed.
                </span>
              </label>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {setup === "record" ? (
                <button
                  className="primary"
                  disabled={blockedUntilAgreed}
                  onClick={() =>
                    proceed(() => {
                      setSetup(null);
                      void recorder.start();
                    })
                  }
                >
                  Start recording
                </button>
              ) : nativeVideo ? (
                // iOS keeps videos and audio in different system pickers: videos
                // live in Photos (the on-device audio extractor), audio files in
                // the Files app — so the import step offers both sources.
                <>
                  <button
                    className="primary"
                    disabled={blockedUntilAgreed}
                    onClick={() =>
                      proceed(() => {
                        setSetup(null);
                        void importVideo();
                      })
                    }
                  >
                    Video from Photos
                  </button>
                  <button
                    className="primary"
                    disabled={blockedUntilAgreed}
                    onClick={() =>
                      proceed(() => {
                        setSetup(null);
                        fileRef.current?.click();
                      })
                    }
                  >
                    Audio file
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={blockedUntilAgreed}
                  onClick={() =>
                    proceed(() => {
                      setSetup(null);
                      fileRef.current?.click();
                    })
                  }
                >
                  Choose a file
                </button>
              )}
              <button
                className="chip"
                onClick={() => {
                  // A tick they backed out of is not an answer — it must not carry over to the
                  // next thing that asks.
                  setAgreed(false);
                  setSetup(null);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          // With the native extractor, videos go through "Video from Photos"
          // (the audio track is pulled out on-device — a raw lesson video is
          // far over the upload cap), so the file picker is audio-only there.
          // Elsewhere, still accept video and let the size pre-flight give an
          // honest verdict.
          // The explicit extensions matter on iOS: a bare "audio/*" resolves to an
          // incomplete UTType set in the Files picker and GREYS OUT valid .m4a /
          // .m4b files (the format Voice Memos and our own recorder produce), so
          // listing the extensions is what keeps them selectable. (Same iOS UTI
          // gap the score importer works around by dropping its filter entirely.)
          accept={
            nativeVideo
              ? "audio/*,.m4a,.m4b,.mp3,.aac,.wav,.aif,.aiff,.caf"
              : "audio/*,video/*,.m4a,.m4b,.mp3,.aac,.wav,.mp4,.mov,.m4v"
          }
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void ingest(f, (f.name.split(".").pop() || "m4a").toLowerCase(), "import");
          }}
        />
        {recorder.error && (
          <p className="hint" style={{ margin: "8px 0 0", color: "var(--danger, #e5484d)" }}>
            Microphone: {recorder.error}
          </p>
        )}
        {error && (
          <p className="hint" style={{ margin: "8px 0 0", color: "var(--danger, #e5484d)" }}>
            {error}
          </p>
        )}
        {/* The recording outlived a failed transcript — offer it back rather than telling the
            user to "try again" with nothing to try. Hidden while the setup step is open: both
            can carry the consent gate, and one tick must not answer for two different
            recordings. */}
        {pending && !processing && setup === null && (
          <div
            style={{
              margin: "10px 0 0",
              padding: 12,
              borderRadius: 10,
              border: "1px solid var(--rule, #d8d8d8)",
              display: "grid",
              gap: 8,
            }}
          >
            <strong style={{ fontSize: "0.875rem" }}>You have an unfinished lesson</strong>
            {pendingOverCap ? (
              <span className="hint" style={{ margin: 0 }}>
                {pendingWhen ? `${tf("Recorded {when}.", { when: pendingWhen })} ` : ""}
                {oversizedKeptMessage(pending.sizeBytes)}
              </span>
            ) : (
              <span className="hint" style={{ margin: 0 }}>
                The recording is saved on this device{pendingWhen ? ` from ${pendingWhen}` : ""}
                {pending.sizeBytes > 0 ? ` (${(pending.sizeBytes / 1e6).toFixed(1)} MB)` : ""} — it
                just never got a transcript.
              </span>
            )}
            {processingAcceptedAt === null && !pendingOverCap && (
              // "Finish processing" uploads, and it does not pass the setup screen — so a
              // recording captured BEFORE any of this shipped would otherwise be sent with the
              // question never asked. The recording is already on the device either way; what
              // is being agreed to here is sending it on.
              <>
                <ProcessingNotice />
                <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: "0.875rem" }}>
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    style={{ marginTop: 3 }}
                  />
                  <span>
                    Everyone in this recording agreed to it being uploaded and transcribed. If
                    anyone is under 18, their parent or guardian has agreed.
                  </span>
                </label>
              </>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!pendingOverCap && (
                <button
                  type="button"
                  className="primary"
                  disabled={blockedUntilAgreed}
                  onClick={() => proceed(() => void retryPending())}
                >
                  Finish processing
                </button>
              )}
              <button type="button" onClick={() => void discardPending()}>
                Discard recording
              </button>
            </div>
          </div>
        )}
      </section>

      {lessons.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          No lessons yet. Record one after your next lesson and it'll appear here.
        </p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {lessons.map((l) => (
            <button
              key={l.id}
              onClick={() => setSelectedId(l.id)}
              className="feed-section"
              style={{
                textAlign: "left",
                border: "none",
                cursor: "pointer",
                color: "inherit",
                display: "grid",
                gap: 2,
              }}
            >
              <span style={{ fontWeight: 600 }}>{l.title}</span>
              <span className="hint">
                {new Date(l.createdAt).toLocaleDateString(appLocale())}
                {l.durationS ? ` · ${fmtClock(Math.round(l.durationS))}` : ""}
                {l.summary.practice_checklist.length > 0
                  ? ` · ✓ ${(l.homeworkDone ?? []).length}/${l.summary.practice_checklist.length}`
                  : ""}
              </span>
              {l.summary.headline && (
                <span className="hint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {l.summary.headline}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
