"""Audio pipeline (Phase 4/5): recording -> list[PitchPoint], vibrato removed.

The "what was actually played" half. Pure librosa/numpy; never touches MusicXML.
Adapted from https://github.com/29ken/main-tentacles (engine/audio_pipeline.py).

Uses librosa pYIN (installs everywhere, runs on CPU). Swapping to CREPE later
changes ONLY detect_pitch() — nothing downstream. The same alignment is reused
in Phase 5 (audio-to-audio comparison vs a reference recording).

Run standalone:  python -m app.scoring.audio_pipeline path/to/take.wav
"""

from __future__ import annotations

import functools
import math
import os
import warnings

import librosa
import numpy as np

from ..media_guard import UnsafeMediaError
from .contract import PitchPoint, MaskedVoice
from .pitch_detectors import active_floor, detect_f0

# How often we measure pitch. 10 ms steps = 100 measurements per second.
HOP_MS = 10
CONFIDENCE_FLOOR = 0.5   # ignore measurements we are not at least this sure of
# Anything quieter than this many dB below the loudest moment counts as silence
# and gets trimmed off the front and back of the recording.
SILENCE_TOP_DB = 30

# Hard ceiling on how much audio we decode from ONE take. The upload cap is in bytes, but
# bytes ≠ duration: 30 MB of AAC is ~31 minutes, which decodes to a ~360 MB float32 array
# on a 2 GB box. 10 minutes is far longer than any real practice take.
MAX_DECODE_SECONDS = int(os.environ.get("TENTACLE_MAX_DECODE_SECONDS", "600"))
# Wall-clock ceiling on ONE ffmpeg decode. A real take decodes far faster than realtime
# (seconds for a 10-minute file), so this only ever fires on a wedged/pathological input,
# which must not hold a heavy-pool worker past the request's own ANALYZE_TIMEOUT_S.
FFMPEG_DECODE_TIMEOUT_S = int(os.environ.get("TENTACLE_FFMPEG_DECODE_TIMEOUT_S", "60"))
# How far from the local register a frame must be before we treat it as an
# octave error. ~1.9x leaves real melodic leaps (even a major 7th, ~1.89x)
# untouched but folds a true octave jump (2.0x) back into place.
OCTAVE_FOLD_RATIO = 1.9

# Onset detection (rhythm). Spectral-flux onset picking has perfect recall on a
# violin but fires spuriously on vibrato / glissando / noise (pitch & broadband
# wobble look like flux even with no new attack) — which both halves onset
# precision AND can capture the tempo fit (a 5.5 Hz vibrato's periodic false onsets
# pull a slow piece's tempo ~28% off). A real note attack shows an ENERGY rise; a
# mid-note wobble does not. So we keep every flux onset (backtracked to its local
# energy minimum) only if the loudness PEAK just after it clears that minimum by a
# margin — rejecting the wobble while keeping real attacks. On the synthetic bench
# this lifts onset F1 0.81→0.98 and cuts mean tempo error 4.8%→0.8%. The margin
# clears both sides: vibrato/noise false onsets measure <1.10x the local floor;
# real attacks (even a shallow 12 ms note transition) measure >1.15x.
ONSET_HOP = 512               # librosa onset default (frames are in these units)
ONSET_ENERGY_RATIO = 1.12     # attack peak must be >= this x the local energy floor
ONSET_ABS_FLOOR = 0.10        # ...AND >= this x the take's loudest frame (kills decay-tail false onsets)
ONSET_ATTACK_MS = 70          # window after the onset to look for the attack peak
ONSET_PREROLL_MS = 100        # silent pad so the FIRST onset can backtrack (see detect_onsets)

# --- Chord / double-stop analysis (adapted from 29ken/main-tentacles) ----------
# Score-informed multi-pitch: instead of blind polyphonic detection, we measure
# each pitch the SCORE expects directly from the FFT spectrum of the chord window,
# tracking harmonics and resolving shared/colliding partials between the stops.
CHORD_MAX_SECONDS = 1.5      # cap the analysis window (a stable middle slice)
CHORD_MIN_SAMPLES = 1024     # too-short windows can't resolve low pitches
CHORD_HARMONICS = 6          # harmonics summed to locate each fundamental
FUND_SEARCH_CENTS = 80       # how far around the expected pitch to hunt the peak
HARMONIC_SEARCH_CENTS = 40   # tighter search for each harmonic
COLLISION_CENTS = 35         # two partials this close are "the same" (shared)
OCTAVE_SEP_CENTS = 4         # floor for the octave-separation guard; the real guard is
                             # max(this, the FFT main-lobe width) so it tracks the actual
                             # resolution limit (wide in cents low, narrow high) instead of
                             # abstaining on detunes the spectrum could resolve
GUARD_LOBE_BINS = 2.5        # FFT main-lobe width to exclude around a shared peak
OCTAVE_MIN_REL = 0.1         # an upper octave must be >=10% of the shared peak

CHORD_EDGE_TRIM = 0.15       # ignore attack/release edges of the chord window
CHORD_EDGE_MAX_S = 0.05      # ...but trim at most this much (rolled chords speak low strings early)
CHORD_PRESENCE_RATIO = 4.0   # a real partial must stand this far above the noise
CHORD_FUND_DOMINANT_RATIO = 12.0  # a fundamental this far above noise confirms a voice
                                  # on its own (real high notes whose harmonics all
                                  # collide); leakage never reaches it

# "What did you actually play?" — when the tight per-target search finds nothing at a
# scored pitch (a neighbour MISREAD, e.g. E read as F), hunt wider to NAME the note the
# player really played, staying clear of the other stops so it can't re-detect a
# correctly-played voice. Feedback only — never changes the grade.
IDENTIFY_MAX_CENTS = 400.0   # hunt this far around a missing target (up to a major 3rd)
IDENTIFY_GUARD_CENTS = 60.0  # stay this far from another stop / its harmonics

# --- TIME-AWARE chord analysis (3-4 note string chords) -------------------------
# A violin can't sound 3-4 strings at once: the bow rolls G->D->A->E, so notes
# start at different times and low strings often speak only briefly. Measuring one
# averaged spectrum over the whole chord would dilute or miss those brief low notes.
# Instead we locate WHEN each expected pitch sounds (a coarse spectrogram), then
# measure its pitch precisely over just that span. Simultaneous double stops still
# work — every note is active the whole window, so the span is the whole window.
ACT_NFFT = 4096            # spectrogram window (samples) for locating notes in time
ACT_MAX_SECONDS = 12.0     # ...over at most this much of the chord window. Unlike the
                           # precise measurement below, which slices a CHORD_MAX_SECONDS
                           # middle, this one ran over the window whole — and a window is
                           # sized by the score, so a crafted (or merely absurd) note
                           # duration stretched it to the entire decoded take and asked
                           # librosa for a ~1 GB STFT on a 2 GB task. Locating a note in
                           # time never needs more than a few seconds of context: a rolled
                           # chord staggers its strings by a fraction of a second, and a
                           # voice that has not spoken 12 s in is not going to. It bounds
                           # the SEARCH only: the pitch is still measured over the span
                           # the search returns, or over the whole window when it finds
                           # nothing usable, so no window's measured pitch moves.
ACT_HARMONICS = 4          # harmonics summed to gauge a note's presence over time
ACT_BAND_CENTS = 50        # half-width of the band summed around each harmonic
ACT_ON_FRAC = 0.35         # a note is "sounding" in frames above this x its own peak
ACT_PRESENCE_RATIO = 3.0   # peak activation must beat this x the spectrogram noise floor


class FfmpegUnavailable(RuntimeError):
    """ffmpeg/ffprobe are not installed here. Distinct from a decode that RAN and
    failed: only this one may send _read_audio on to librosa's audioread tier, whose
    own ffmpeg is spawned with none of the guards (no protocol whitelist, no timeout).
    On a box that has ffmpeg, a file ffmpeg refused is refused."""


def _ffmpeg_decode(path: str):
    """Decode any ffmpeg-readable file to (mono float32, sample_rate) at native sr.

    The app records compressed M4A/AAC (and WebM), which libsndfile can't open — the
    old fallback was librosa's audioread path, which decodes frame-by-frame in Python
    and is ~50x SLOWER (>10 s for a 60 s take, dominating the whole analysis). Piping
    ffmpeg straight to raw f32 PCM is the same decode without the Python overhead.

    Native sample rate is read first via ffprobe so we don't resample here (YIN
    resamples to 16 kHz later anyway; onsets/chord-FFT want the full rate). Raises if
    ffmpeg/ffprobe are unavailable or the decode fails, so the caller can fall back.
    """
    import shutil
    import subprocess

    from ..media_guard import PROTOCOL_WHITELIST, guard

    if shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None:
        raise FfmpegUnavailable("ffmpeg/ffprobe not available")
    # Refuses a playlist / concat list / SDP — an upload that names OTHER files for
    # ffmpeg to open — before anything decodes it (see media_guard), and probes the
    # rest. This is an unauthenticated route, so the upload is untrusted bytes.
    info = guard(path)
    streams = info.get("streams") or []
    sr_str = str((streams[0] if streams else {}).get("sample_rate", ""))
    # iOS's MediaRecorder emits a fragmented MP4 whose sample rate ffprobe often can't
    # read from the container header — but ffmpeg still decodes the audio fine. So
    # fall back to a standard rate and let ffmpeg resample to it, instead of bailing
    # (this is what made the phone's "get full report" always fail).
    sr = int(sr_str) if sr_str.isdigit() else 48000
    # Clamp the DECLARED rate to an audio-sane band. A container can name any rate it
    # likes (AAC's explicit-frequency field is 24 bits — up to ~16 MHz), ffprobe reports
    # it verbatim, and an unclamped `-ar` would ask ffmpeg to resample the whole take to
    # it: 16 MHz × 600 s × 4 B ≈ 38 GB of raw PCM buffered right here → OOM of the API.
    # `-t` alone doesn't help — it bounds seconds, and seconds × a limitless rate is a
    # limitless sample count. YIN resamples to 16 kHz downstream and onsets/chord-FFT are
    # happy at 48 k, so a real take loses nothing when a wild rate falls back to 48 k.
    if not (8000 <= sr <= 192_000):
        sr = 48000
    # Bound the DECODED duration, not just the upload's byte size. The route caps bytes
    # (MAX_AUDIO_MB), but 30 MB of AAC is ~31 minutes, which lands here as one mono
    # float32 array of ~360 MB — and several can be resident at once (lru_cache) on a
    # 2 GB task. `-t` makes a long take cost a bounded amount of RAM instead of an OOM.
    # The protocol whitelist pins every nested open to the file protocol: nothing a
    # container names can reach the network. `timeout=` kills a decode that grinds
    # (a wedged/pathological input) so it can't hold a heavy-pool worker indefinitely.
    try:
        proc = subprocess.run(
            ["ffmpeg", "-v", "error", "-protocol_whitelist", PROTOCOL_WHITELIST, "-i", path,
             "-t", str(MAX_DECODE_SECONDS), "-f", "f32le", "-ac", "1", "-ar", str(sr), "-"],
            capture_output=True,
            timeout=FFMPEG_DECODE_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired as e:
        # A hung/pathological decode is refused, not retried through the last-resort
        # librosa tier — that spawns its own un-pinned, un-timed ffmpeg (see _read_audio).
        raise UnsafeMediaError("recording decode timed out") from e
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", "replace").strip()[-300:]
        raise RuntimeError(f"ffmpeg decode failed (rc={proc.returncode}): {err}")
    y = np.frombuffer(proc.stdout, dtype=np.float32).copy()  # copy: frombuffer is read-only
    if y.size == 0:
        raise RuntimeError("ffmpeg produced no samples")
    return y, sr


def _read_audio(path: str):
    """Decode an audio file to (mono float32, sample_rate), robust to format.

    Three tiers, fastest applicable first:
      1. ``soundfile`` (libsndfile) — fast, no subprocess; covers WAV / FLAC / OGG /
         (newer) MP3.
      2. ``ffmpeg`` piped to raw PCM — fast; covers what libsndfile can't (M4A/AAC,
         WebM, some MP3s), which is exactly what the app records. ~50x faster than
         tier 3 on those formats.
      3. librosa's audioread path — the last-resort decoder (slow, Python frame loop),
         with its planned-removal FutureWarning suppressed since it's informational.
         Reached ONLY when tier 2 is not installed: audioread spawns its own ffmpeg
         with none of tier 2's guards, so a file the pinned ffmpeg refused — a DASH
         manifest whose probe failed, a container it would not demux — must not get a
         second, unguarded attempt. On the same binary the answer would be the same
         anyway; the only thing the retry could add is the nested open.
    """
    import warnings

    import soundfile as sf

    def _capped(y, sr: int):
        # Every tier must honour the duration cap, not just ffmpeg — soundfile/librosa
        # would otherwise still materialise a 30-minute take as one huge float32 array.
        limit = int(sr) * MAX_DECODE_SECONDS
        return np.asarray(y[:limit], dtype=np.float32), int(sr)

    try:
        # Cap the read AT THE SOURCE, not after: a ~1KB FLAC/OGG can advertise
        # billions of near-silence frames, and an unbounded sf.read materialises
        # them all (GBs) before _capped ever slices. sf.info reads only the
        # header, so the decode itself is what gets bounded — same contract as
        # the ffmpeg `-t` and librosa `duration=` tiers. The header's rate and
        # channel count are untrusted too, so bound total SAMPLES, not seconds
        # (a claimed 1MHz x 8ch file must not multiply the cap away).
        info = sf.info(path)
        max_samples = 192_000 * MAX_DECODE_SECONDS
        frames = min(
            int(info.samplerate) * MAX_DECODE_SECONDS,
            max_samples // max(1, int(info.channels)),
        )
        if frames <= 0:
            raise ValueError(f"unusable sample rate {info.samplerate}")
        y, sr = sf.read(path, dtype="float32", always_2d=False, frames=frames)
        if getattr(y, "ndim", 1) > 1:
            y = y.mean(axis=1)
        return _capped(y, sr)
    except Exception:
        pass
    try:
        y, sr = _ffmpeg_decode(path)
        return _capped(y, sr)
    except FfmpegUnavailable:
        # Only the ABSENCE of ffmpeg sends a take on to the last-resort tier. A
        # reference list (UnsafeMediaError), a timed-out decode, or a file ffmpeg ran on
        # and refused all propagate: the tier below spawns its own ffmpeg (audioread)
        # with none of the guards, which would be exactly the nested open the guard
        # exists to prevent — and on the same binary it cannot decode what this did not.
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            y, sr = librosa.load(path, sr=None, mono=True, duration=MAX_DECODE_SECONDS)
        return _capped(y, sr)


# At most 2 decoded takes resident — one per analysis slot. (Was 4: each can be hundreds
# of MB of float32, and the box only has 2 GB.)
@functools.lru_cache(maxsize=2)
def _decode_cached(wav_path: str, _mtime: float):
    """One decode + one silence-trim per (path, mtime), shared by every stage.

    Returns ``(raw, trimmed, sr, lead_samples)``. ``trimmed`` is a view into
    ``raw`` (``librosa.effects.trim`` slices, not copies), so caching both pins a
    SINGLE array — no more memory than caching the trim alone once did, while the
    untrimmed readers (``leading_silence_ms``, ``audio_quality``,
    ``write_lead_trimmed``) reuse this decode instead of each shelling out to
    ffmpeg again. A phone ``.m4a`` previously cost three identical ~200 ms decodes
    per analysis (the trim path plus those two untrimmed readers); now it costs
    one. ``lead_samples`` is trim's front index, so ``leading_silence_ms`` reuses
    this trim rather than recomputing an identical one. Callers must not mutate the
    returned arrays; none do (same contract as before).
    """
    raw, sr = _read_audio(wav_path)
    if raw.size == 0:
        return raw, raw, sr, 0
    trimmed, idx = librosa.effects.trim(raw, top_db=SILENCE_TOP_DB)
    return raw, trimmed, sr, int(idx[0])


def load_trimmed(wav_path: str):
    """Load a recording as mono and trim leading/trailing silence.

    Every stage that reads the audio (pitch detection, onsets, chord analysis)
    goes through here so they share the SAME zero point — the first real note sits
    at t=0 for all of them. Decoding is the slow part and each analysis loads the
    same file 2-3x, so the result is memoised (keyed by path + mtime, so an edited
    file re-decodes). Callers must not mutate the returned array; none do.
    """
    _raw, trimmed, sr, _lead = _decode_cached(wav_path, os.path.getmtime(wav_path))
    return trimmed, sr


def _load_raw_cached(wav_path: str):
    """Decoded audio BEFORE silence-trim, sharing the cached decode above."""
    raw, _trimmed, sr, _lead = _decode_cached(wav_path, os.path.getmtime(wav_path))
    return raw, sr


def clear_decoded_audio_cache() -> None:
    """Free the decoded-audio memo (multi-MB float arrays per take).

    The cache exists so one request's pipeline stages share a single decode;
    uploads land at unique temp paths, so entries are useless once the request
    ends — but would otherwise pin the last few takes in RAM indefinitely. The
    upload endpoints call this in their ``finally``. A concurrent request losing
    its entry mid-flight just re-decodes (slower, never wrong).
    """
    _decode_cached.cache_clear()


def audio_duration(wav_path: str) -> float:
    """Length in seconds of the recording AFTER silence-trim (the played span)."""
    y, sr = load_trimmed(wav_path)
    return len(y) / sr if sr else 0.0


def leading_silence_ms(wav_path: str) -> float:
    """Milliseconds of silence trimmed from the FRONT of the recording.

    Analysis runs on the silence-trimmed audio (beat 0 ~ first sound), but the
    client plays back the ORIGINAL file — so this is the offset that maps original
    playback time onto the analysis timeline, anchoring a playback cursor. 0 when
    the take starts immediately or can't be read.
    """
    try:
        raw, _trimmed, sr, lead = _decode_cached(wav_path, os.path.getmtime(wav_path))
        if raw.size == 0 or not sr:
            return 0.0
        return float(lead) / sr * 1000.0
    except Exception:  # noqa: BLE001 - a cursor anchor must never fail the grade
        return 0.0


def write_lead_trimmed(wav_path: str, lead_ms: float) -> str:
    """Write a copy of the recording with the first ``lead_ms`` removed, as a WAV;
    return the new temp path (the caller owns and deletes it).

    The live play-along records the mic from the moment it opens — BEFORE the
    one-bar metronome count-in — so a "Get full report" take begins with the
    count-in (clicks the mic picks up off the speaker), not the music. Every
    analysis stage anchors t=0 to the first sound (:func:`load_trimmed`), so that
    count-in shifts the whole score grid a bar early and intonation collapses. The
    client knows exactly where the piece's beat 0 falls and sends it as ``lead_ms``;
    dropping that lead makes the upload start on note 1, like a plain recording.

    Falls back to a no-op trim (returns a faithful copy) if the lead is junk —
    non-positive, or longer than the take — so a bad value can never empty the audio.
    """
    import tempfile

    import soundfile as sf

    y, sr = _load_raw_cached(wav_path)
    n = int(round(max(0.0, lead_ms) / 1000.0 * sr))
    if 0 < n < len(y):
        y = y[n:]
    fd, out = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        sf.write(out, y, sr)
    except Exception:
        # The caller only learns the path from a successful return, so a failed write
        # is ours to remove — left behind, it leaked one WAV per unwritable take.
        try:
            os.unlink(out)
        except OSError:
            pass
        raise
    return out


def detect_pitch(
    y: np.ndarray, sr: int, engine: str | None = None, instrument: str | None = None
):
    """Return (frequencies_hz, confidences, hop_seconds).

    Delegates the actual f0 estimation to ``pitch_detectors`` so the engine is
    swappable (fast YIN by default; pYIN or CREPE when chosen + available).
    ``engine`` is an optional per-request override; ``instrument`` selects YIN's
    low-frequency config so a cello/bass low string is trackable (default keeps the
    violin config). Everything downstream — vibrato smoothing, octave fixing,
    alignment, chord analysis — consumes this same shape unchanged.
    """
    hop_length = int(sr * HOP_MS / 1000)
    freqs, confs = detect_f0(y, sr, hop_length, engine, instrument)
    hop_seconds = hop_length / sr
    return freqs, confs, hop_seconds


def _rolling_nonzero_median(freqs: np.ndarray, window: int) -> np.ndarray:
    """Rolling median of each frame's window, ignoring zero (unvoiced) frames.

    Returns NaN where a window held no voiced frame. Vectorised (no Python loop).
    """
    half = window // 2
    f = np.where(freqs > 0, freqs.astype(float), np.nan)
    padded = np.pad(f, (half, half), constant_values=np.nan)
    win = np.lib.stride_tricks.sliding_window_view(padded, window)
    with warnings.catch_warnings():  # all-NaN window -> NaN, quietly
        warnings.simplefilter("ignore", category=RuntimeWarning)
        return np.nanmedian(win, axis=1)


def smooth_vibrato(freqs: np.ndarray, window: int = 15) -> np.ndarray:
    """Rolling median of the pitch contour: keeps the center, removes the wobble.

    Median (not mean) so vibrato peaks don't drag the center, and it never
    invents fake in-between pitches at note boundaries. Vectorised.
    """
    if window % 2 == 0:
        window += 1
    if len(freqs) == 0:
        return freqs
    med = _rolling_nonzero_median(freqs, window)
    return np.where(np.isnan(med), freqs, med)  # keep 0 where no voiced neighbour


def fix_octave_jumps(freqs: np.ndarray, window: int = 15) -> np.ndarray:
    """Fold stray octave-jumped frames back into the local register.

    Each frame is compared to the median of its neighbours (the local "true
    register") and halved/doubled until within a tritone of it. Fixes short
    octave glitches at onsets/bow noise. It cannot fix a note detected entirely
    in the wrong octave (no correct neighbours to anchor to) — the score-based
    fix in scoring.snap_to_octave handles that case. Vectorised (closed-form
    log2 shift instead of the per-frame halve/double loop).
    """
    if window % 2 == 0:
        window += 1
    if len(freqs) == 0:
        return freqs
    f = freqs.astype(float)
    ref = _rolling_nonzero_median(freqs, window)  # local register per frame
    out = f.copy()
    valid = (f > 0) & ~np.isnan(ref) & (ref > 0)
    ratio = np.ones_like(f)
    ratio[valid] = f[valid] / ref[valid]
    shift = np.zeros(len(f))
    hi = valid & (ratio > OCTAVE_FOLD_RATIO)
    lo = valid & (ratio < 1.0 / OCTAVE_FOLD_RATIO)
    shift[hi] = -np.ceil(np.log2(ratio[hi] / OCTAVE_FOLD_RATIO))
    shift[lo] = np.ceil(np.log2(1.0 / (ratio[lo] * OCTAVE_FOLD_RATIO)))
    out[valid] = f[valid] * (2.0 ** shift[valid])
    return out


def _track_points(
    freqs: np.ndarray, confs: np.ndarray, hop_seconds: float, floor: float
) -> list[PitchPoint]:
    points: list[PitchPoint] = []
    for i, (hz, conf) in enumerate(zip(freqs, confs)):
        if hz > 0 and conf >= floor:
            points.append(
                PitchPoint(
                    timestamp_ms=int(i * hop_seconds * 1000),
                    detected_hz=round(float(hz), 3),
                    confidence=round(float(conf), 3),
                )
            )
    return points


def analyze_audio_tracks(
    wav_path: str, engine: str | None = None, instrument: str | None = None
) -> tuple[list[PitchPoint], list[PitchPoint]]:
    """Full pipeline returning BOTH contours: ``(smoothed, raw)``.

    ``smoothed`` is the graded track (octave-fixed + vibrato-smoothed) — what
    alignment, scoring and the gesture classifier are calibrated to. ``raw`` is
    the same detection after octave fixing but BEFORE vibrato smoothing: the
    contour that still contains the oscillation. Vibrato metrics must read
    ``raw`` — the 150 ms grading median attenuates the very wobble they measure
    (a violin's 5-7 Hz vibrato has a 140-200 ms period, so rate survives the
    filter but extent is crushed).

    ``instrument`` selects YIN's low-frequency config (cello/bass low strings);
    the default keeps the violin config so every existing caller is unchanged.
    """
    y, sr = load_trimmed(wav_path)

    freqs, confs, hop_seconds = detect_pitch(y, sr, engine, instrument)
    fixed = fix_octave_jumps(freqs)
    smoothed = smooth_vibrato(fixed)

    floor = active_floor(engine)  # engine-appropriate voicing gate (YIN=energy, pYIN=prob)
    return (
        _track_points(smoothed, confs, hop_seconds, floor),
        _track_points(fixed, confs, hop_seconds, floor),
    )


def analyze_audio(
    wav_path: str, engine: str | None = None, instrument: str | None = None
) -> list[PitchPoint]:
    """Full audio pipeline: load -> trim silence -> detect -> de-octave -> smooth.

    ``engine`` is an optional per-request detector override (the client's dropdown);
    when None the env-configured engine is used. ``instrument`` selects YIN's low-
    frequency config (cello/bass); the default keeps the violin config.
    """
    return analyze_audio_tracks(wav_path, engine, instrument)[0]


def warmup() -> None:
    """Pre-compile the numba/librosa JIT paths (pitch + onset detection) at startup.

    librosa's detectors JIT-compile on their FIRST call in a process — ~2s on a fast
    machine, but MINUTES on the 0.5 vCPU Fargate task, which made the very first
    ``/analyze`` after a deploy look like a hang. Running a tiny synthetic take through
    the real detectors here compiles exactly those functions ahead of any request, so
    real reports are warm (sub-second). Best-effort and silent — if it fails, the first
    request just pays the JIT as before. Call it in a background thread at startup.
    """
    try:
        import os
        import tempfile

        import soundfile as sf

        sr = 22050
        t = np.arange(sr, dtype=np.float32) / sr
        y = (0.1 * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32)  # 1 s tone
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            sf.write(path, y, sr)
            analyze_audio_tracks(path)
            detect_onsets(path)
            # scoring.align_notes warps note windows with this DTW (numba-JIT too).
            warm = np.eye(13)[:, :8]
            librosa.sequence.dtw(X=warm, Y=warm, metric="cosine")
        finally:
            os.unlink(path)
    except Exception:  # noqa: BLE001 — warmup is best-effort
        pass


# --- recording quality (bad-take detection) ---------------------------------
CLIP_PEAK = 0.99        # samples reaching this = clipping / distortion
QUIET_PEAK = 0.03       # peak below this (~ -30 dBFS) = far too quiet to trust
MIN_SOUND_S = 0.4       # less playing than this after trimming = nothing captured


def audio_quality(wav_path: str) -> list[str]:
    """Flag recordings that can't be graded reliably, so the app can ask for a
    re-record instead of trusting the result. Returns human-readable warnings.
    (Adapted from 29ken/main-tentacles.)"""
    y, trimmed, sr, _lead = _decode_cached(wav_path, os.path.getmtime(wav_path))
    if y.size == 0:
        return ["The recording is empty."]
    msgs: list[str] = []
    peak = float(np.max(np.abs(y)))
    if peak >= CLIP_PEAK:
        msgs.append("Recording is clipping (too loud / distorted) — move the mic back or play softer.")
    elif peak < QUIET_PEAK:
        msgs.append("Recording is very quiet — move the mic closer or play louder.")
    if len(trimmed) / sr < MIN_SOUND_S:
        msgs.append("Almost no sound captured — did the recording pick up your playing?")
    return msgs


def detect_onsets(wav_path: str) -> list[float]:
    """Times (ms) where notes actually begin, sharing analyze_audio's zero point.

    Spectral-flux peak-picking (backtracked to each onset's local energy minimum)
    is the high-recall candidate set; we then drop any candidate that isn't a real
    attack — i.e. whose loudness doesn't rise by ONSET_ENERGY_RATIO over the local
    minimum within ONSET_ATTACK_MS. That rejects the spurious onsets vibrato /
    glissando / noise produce mid-note (steady energy) while keeping every true
    re-articulation, which sharpens both the per-note timing and the tempo fit.
    """
    y, sr = load_trimmed(wav_path)
    # Silence-trim anchors the first attack at (or near) sample 0, so backtracking
    # has no pre-attack frames to walk into and reads the FIRST onset ~2 frames
    # (~23 ms) late on every take — a systematic bias that also anchors the tempo
    # fit late. A silent pre-roll gives backtracking that room, but it must stay
    # OUT of the peak-picking signal: onset_detect max-normalizes the flux
    # envelope, and the hard silence→signal edge at the pad boundary becomes that
    # max, drowning every real onset on noisy takes (recall 1.0 → 0.25). So pick
    # peaks on the raw take, then backtrack them on the padded envelope — the pad
    # is a whole number of hops, so frames align exactly between the two.
    pad_frames = max(1, round(ONSET_PREROLL_MS / 1000.0 * sr / ONSET_HOP))
    y_pad = np.concatenate([np.zeros(pad_frames * ONSET_HOP, dtype=y.dtype), y])
    onset_frames = librosa.onset.onset_detect(
        y=y, sr=sr, hop_length=ONSET_HOP, backtrack=False
    )
    if len(onset_frames) == 0:
        return []
    env_pad = librosa.onset.onset_strength(y=y_pad, sr=sr, hop_length=ONSET_HOP)
    onset_frames = librosa.onset.onset_backtrack(onset_frames + pad_frames, env_pad)
    rms = librosa.feature.rms(y=y_pad, frame_length=2 * ONSET_HOP, hop_length=ONSET_HOP)[0]
    # Absolute floor: an onset's attack must also reach a fraction of the take's
    # loudest frame. The RELATIVE ratio above rides on the local floor, so on a
    # near-silent decay tail (real detached playing, ~1s of ringdown between notes)
    # a tiny bump still clears 1.12x its own low floor and fires a false onset — the
    # dominant false-positive on real detached takes (14 onsets for 8 notes; the
    # rejected bumps sit 7-150x below a real attack). Requiring >= 10% of the peak
    # kills those without touching real attacks. Validated on the real onset take
    # and tests/rhythm_bench (F1 and recall unchanged, incl. soft-crescendo notes).
    gpeak = float(rms.max()) if rms.size else 0.0
    win = max(2, int(ONSET_ATTACK_MS / 1000.0 * sr / ONSET_HOP))
    kept = []
    for f in (int(f) for f in onset_frames):
        fr = min(f, len(rms) - 1)                              # guard frame-count off-by-one
        base = rms[max(0, fr - 2):fr + 3].min()               # backtracked energy floor (±2 frames)
        peak = rms[fr:fr + win + 1].max()                      # attack peak just after
        if peak >= base * ONSET_ENERGY_RATIO and peak >= ONSET_ABS_FLOOR * gpeak:
            kept.append(f)
    onset_times = librosa.frames_to_time(np.asarray(kept), sr=sr, hop_length=ONSET_HOP)
    pad_ms = pad_frames * ONSET_HOP / sr * 1000.0
    return [max(0.0, float(t * 1000.0) - pad_ms) for t in onset_times]


@functools.lru_cache(maxsize=16)
def _hann_window(n: int) -> np.ndarray:
    """The Hann window only depends on its length, so the chord analyzer's per-FFT
    ``np.hanning(n)`` recomputed the identical curve every call (per note, per
    harmonic, per chord). Memoise by length and return a SHARED, read-only array —
    callers only multiply by it, never mutate it. Bit-identical to ``np.hanning``."""
    w = np.hanning(n)
    w.setflags(write=False)
    return w


class ChordAnalyzer:
    """Measure each expected pitch of a double stop / chord directly from the audio.

    Score-informed multi-pitch detection (adapted from 29ken/main-tentacles).
    Construct once per recording, then call ``measure()`` for each chord window with
    the pitches the score expects there; returns a detected Hz (or None) per pitch.
    Works off the windowed FFT spectrum: it refines a parabolic peak at each
    expected fundamental, confirms it via harmonics, and resolves stops that share
    a partial (octaves, fifths) so they aren't double-counted.
    """

    def __init__(self, wav_path: str):
        self._wav_path = wav_path
        self._y = None
        self._sr = None
        self._freqs = None

    def _ensure_audio(self):
        if self._y is None:
            self._y, self._sr = load_trimmed(self._wav_path)

    def _spectrum_of(self, seg: np.ndarray) -> np.ndarray:
        """One windowed FFT over a segment, sized to use as much of it as possible
        (capped) for the finest cents resolution that length allows."""
        n = len(seg)
        cap = int(self._sr * CHORD_MAX_SECONDS)
        if n > cap:
            off = (n - cap) // 2
            seg = seg[off:off + cap]
            n = cap
        spectrum = np.abs(np.fft.rfft(seg * _hann_window(n)))
        self._freqs = np.fft.rfftfreq(n, d=1.0 / self._sr)
        return spectrum

    def _spectrum(self, a: int, b: int) -> np.ndarray:
        return self._spectrum_of(self._y[a:b])

    def _spectrogram(self, seg: np.ndarray):
        """Coarse magnitude spectrogram for locating notes in time. Returns
        (S [freq x frame], bin frequencies, hop length in samples)."""
        nf = min(ACT_NFFT, len(seg))
        hop = max(1, nf // 4)
        S = np.abs(librosa.stft(seg, n_fft=nf, hop_length=hop))
        freqs = librosa.fft_frequencies(sr=self._sr, n_fft=nf)
        return S, freqs, hop

    def _activation(self, S, freqs, f0):
        """Energy of pitch f0 over time: summed peak magnitude in a band around
        each harmonic, per frame. High where the note is sounding."""
        act = np.zeros(S.shape[1])
        for h in range(1, ACT_HARMONICS + 1):
            fh = f0 * h
            if fh >= freqs[-1]:
                break
            # freqs is ascending -> the band is a contiguous row range; binary-search
            # its bounds instead of building a boolean mask over every bin. Same rows.
            lo = int(np.searchsorted(freqs, fh * 2 ** (-ACT_BAND_CENTS / 1200.0), "left"))
            hi = int(np.searchsorted(freqs, fh * 2 ** (ACT_BAND_CENTS / 1200.0), "right"))
            if hi > lo:
                act += S[lo:hi, :].max(axis=0)
        return act

    def _active_frames(self, act, sg_noise):
        """The contiguous run of frames where a note is sounding, around its peak.
        Returns (lo, hi) frame indices, or None if it never clears the noise."""
        if len(act) == 0 or act.max() < sg_noise * ACT_PRESENCE_RATIO:
            return None
        thr = ACT_ON_FRAC * float(act.max())
        k = int(np.argmax(act))
        lo = k
        while lo > 0 and act[lo - 1] >= thr:
            lo -= 1
        hi = k
        while hi < len(act) - 1 and act[hi + 1] >= thr:
            hi += 1
        return lo, hi

    def _window_bounds(self, start_ms, end_ms):
        self._ensure_audio()
        sr = self._sr
        t0, t1 = start_ms / 1000.0, end_ms / 1000.0
        pad = min((t1 - t0) * CHORD_EDGE_TRIM, CHORD_EDGE_MAX_S)
        a = max(0, int(round((t0 + pad) * sr)))
        b = min(len(self._y), int(round((t1 - pad) * sr)))
        if b - a < CHORD_MIN_SAMPLES:
            a = max(0, int(round(t0 * sr)))
            b = min(len(self._y), int(round(t1 * sr)))
        return (a, b) if b - a >= CHORD_MIN_SAMPLES else None

    def refine(self, start_ms, end_ms, rough_hz, search_cents=6.0):
        """Sharpen a rough pitch (e.g. fast-YIN's coarse median) to sub-cent
        precision: one FFT over the note window, parabola-interpolate the peak near
        ``rough_hz``. The search is deliberately TIGHT (~one quantisation step) — it
        trusts the rough pitch for the note's identity and only removes the grid
        rounding, so it can't drift to a neighbour or sideband. Falls back to
        rough_hz if nothing fits. (Adapted from 29ken/main-tentacles.)"""
        if rough_hz <= 0:
            return rough_hz
        bounds = self._window_bounds(start_ms, end_ms)
        if bounds is None:
            return rough_hz
        spectrum = self._spectrum_of(self._y[bounds[0]:bounds[1]])
        df = self._freqs[1] - self._freqs[0]
        peak_hz, _ = self._refine_peak(spectrum, rough_hz, df, search_cents)
        return peak_hz if peak_hz is not None else rough_hz

    def measure(self, start_ms: float, end_ms: float, target_hzs: list[float]) -> list["float | MaskedVoice | None"]:
        """Detected Hz (or None, or a MaskedVoice) for each expected pitch in this chord window.

        Time-aware: a coarse spectrogram locates WHEN each expected pitch sounds
        (rolled string chords stagger onsets; low strings may speak only briefly),
        then each pitch is measured precisely over just its active span. A
        simultaneous double stop has every note active the whole window, so each
        span is the whole window — same as the simpler behaviour.
        """
        bounds = self._window_bounds(start_ms, end_ms)
        if bounds is None:
            return [None] * len(target_hzs)
        a, b = bounds
        # The ACTIVATION pass (locating each voice in time) reads at most the first
        # ACT_MAX_SECONDS of the window: every voice of a chord speaks at its onset, so
        # that is where there is anything to find, and the window is sized by the SCORE
        # — an absurd notated duration would otherwise hand librosa the whole take.
        # The precise measurement below still spans whatever the window says, so a
        # window longer than this is measured from the same audio it always was.
        act_end = min(b, a + int(self._sr * ACT_MAX_SECONDS))
        seg = self._y[a:act_end]
        S, sfreqs, hop = self._spectrogram(seg)
        sg_noise = float(np.median(S)) + 1e-12
        nf = min(ACT_NFFT, len(seg))

        # Measure low note first so its fundamental is known when a higher note
        # hides in its harmonics (the octave/unison case). target_hzs are low-first.
        # Identical sub-spans (every voice of a SIMULTANEOUS stop spans the whole window)
        # yield the SAME FFT — compute each distinct span once and reuse it. The cache
        # also stores the bin frequencies, since _spectrum_of sets self._freqs as a side
        # effect that the downstream df / peak math reads. Output is bit-identical.
        spec_cache: dict[tuple[int, int], tuple] = {}
        measured: list[float | None] = []
        lower_funds: list[float] = []
        for i, f0 in enumerate(target_hzs):
            frames = self._active_frames(self._activation(S, sfreqs, f0), sg_noise)
            if frames is None:
                measured.append(None)
                continue
            f_lo, f_hi = frames
            # Absolute sample offsets, not offsets into seg: the span located above is
            # measured out of the FULL window. A voice still sounding where the search
            # stopped looking runs to the end of the WINDOW, not to the end of the
            # search — otherwise capping the search would move the audio every long
            # window is measured from, and a simultaneous double stop (every voice
            # active throughout, the case the docstring promises is unchanged) would be
            # measured from its first twelve seconds instead of its middle.
            lo2 = a + f_lo * hop
            hi2 = a + f_hi * hop + nf
            hi2 = b if hi2 >= act_end else min(b, hi2)
            if hi2 - lo2 < CHORD_MIN_SAMPLES:     # span too brief -> use whole window
                lo2, hi2 = a, b
            cached = spec_cache.get((lo2, hi2))
            if cached is not None:
                spectrum, self._freqs = cached
            else:
                spectrum = self._spectrum_of(self._y[lo2:hi2])
                spec_cache[(lo2, hi2)] = (spectrum, self._freqs)
            noise = float(np.median(spectrum)) + 1e-12
            others = target_hzs[:i] + target_hzs[i + 1:]
            val = self._measure_one(spectrum, noise, f0, others, lower_funds)
            measured.append(val)
            # A masked voice adds no fundamental of its own — its partials are already
            # the lower stop's — so it does not join the set later voices hide behind.
            if val is not None and not isinstance(val, MaskedVoice):
                lower_funds.append(val)
        return measured

    def identify(self, start_ms, end_ms, expected_hz: float,
                 avoid_hzs: list[float]) -> float | None:
        """Find the note the player ACTUALLY played near a missing target — the
        "what did you play instead?" pass. Returns its Hz, or None.

        ``measure()`` only searches ±FUND_SEARCH_CENTS around each EXPECTED pitch, so a
        neighbour misread (E read as F, a semitone+ away) returns None there. This hunts
        wider (±IDENTIFY_MAX_CENTS) to recover the played note's identity for feedback,
        while staying clear of the other stops (``avoid_hzs``) and their harmonics — so
        it can't simply re-detect a voice that WAS played correctly — and requires
        harmonic support, like ``measure()``, so it names a real note, not leakage.
        """
        bounds = self._window_bounds(start_ms, end_ms)
        if bounds is None:
            return None
        spectrum = self._spectrum_of(self._y[bounds[0]:bounds[1]])
        df = self._freqs[1] - self._freqs[0]
        noise = float(np.median(spectrum)) + 1e-12

        # Never hunt past (almost) the way to another stop, or we'd just grab it.
        search = IDENTIFY_MAX_CENTS
        for o in avoid_hzs:
            if o > 0:
                gap = abs(1200.0 * math.log2(o / expected_hz))
                if gap > 1e-6:
                    search = min(search, max(IDENTIFY_GUARD_CENTS, gap - IDENTIFY_GUARD_CENTS))
        lo = expected_hz * 2 ** (-search / 1200.0)
        hi = expected_hz * 2 ** (search / 1200.0)
        mags = np.where((self._freqs >= lo) & (self._freqs <= hi), spectrum, 0.0)

        floor = noise * CHORD_PRESENCE_RATIO
        for _ in range(6):  # walk the few strongest peaks in the band, loudest first
            k = int(np.argmax(mags))
            if mags[k] < floor:
                return None
            cand_hz, _ = self._parabolic(spectrum, k, df)
            mags[max(0, k - 3):k + 4] = 0.0  # blank this lobe so argmax finds the next peak
            if self._is_other_stop(cand_hz, avoid_hzs):
                continue
            if self._has_harmonic_support(spectrum, cand_hz, noise, df, avoid_hzs):
                return cand_hz
        return None

    @staticmethod
    def _is_other_stop(freq: float, avoid_hzs: list[float]) -> bool:
        """True if ``freq`` is one of the avoid notes, a harmonic of one, or a
        sub-harmonic of one (either octave/fifth direction) — i.e. not a new note."""
        for o in avoid_hzs:
            if o <= 0:
                continue
            for a, b in ((freq, o), (o, freq)):
                m = round(a / b)
                if m >= 1 and abs(1200.0 * math.log2(a / (m * b))) < COLLISION_CENTS:
                    return True
        return False

    def _has_harmonic_support(self, spectrum, f_hz, noise, df, avoid_hzs) -> bool:
        """Real-note test (mirrors ``_measure_one``'s gate): a dominant fundamental, or
        at least two partials above the presence floor — counting only harmonics that
        DON'T coincide with another stop, so we never borrow its energy as support. The
        floor is the louder of global noise and the LOCAL background, so a peak on a
        neighbour's skirt (a semitone misread that's really the other note) is rejected."""
        _, f_mag = self._refine_peak(spectrum, f_hz, df, 8.0)
        ref = max(noise, self._local_floor(spectrum, f_hz))
        floor = ref * CHORD_PRESENCE_RATIO
        if f_mag >= ref * CHORD_FUND_DOMINANT_RATIO:
            return True
        strong = 1 if f_mag >= floor else 0
        for h in range(2, CHORD_HARMONICS + 1):
            ideal = f_hz * h
            if ideal >= self._freqs[-1]:
                break
            if self._collides(ideal, avoid_hzs):
                continue
            _, mag = self._refine_peak(spectrum, ideal, df, HARMONIC_SEARCH_CENTS)
            if mag >= floor:
                strong += 1
        return strong >= 2

    def _measure_one(self, spectrum, noise, f0, other_hzs, lower_funds) -> float | None:
        df = self._freqs[1] - self._freqs[0]

        # If a lower stop already owns the partial near f0 (shared octave/fifth),
        # measure f0 in that peak's shadow instead of grabbing the shared energy.
        shared_hz = None
        for fl in lower_funds:
            m = round(f0 / fl)
            if m >= 1 and abs(1200.0 * math.log2(f0 / (m * fl))) < COLLISION_CENTS:
                shared_hz = m * fl
                break

        search = FUND_SEARCH_CENTS
        for o in other_hzs:
            gap = abs(1200.0 * math.log2(o / f0))
            if gap < COLLISION_CENTS:
                continue
            search = min(search, 0.45 * gap)
        search = max(search, 15.0)

        if shared_hz is not None:
            return self._measure_hidden(spectrum, noise, f0, shared_hz, search, df)

        f_hz, f_mag = self._refine_peak(spectrum, f0, df, search, require_local_max=True)
        if f_hz is None:
            return None

        ests = [f_hz]
        weights = [f_mag]
        for h in range(2, CHORD_HARMONICS + 1):
            ideal = f_hz * h
            if ideal >= self._freqs[-1]:
                break
            if self._collides(ideal, other_hzs):
                continue
            peak_hz, mag = self._refine_peak(spectrum, ideal, df, HARMONIC_SEARCH_CENTS)
            if peak_hz is not None:
                ests.append(peak_hz / h)
                weights.append(mag)

        # A real bowed note shows a HARMONIC SERIES — several partials standing above
        # the noise. A single spurious peak (spectral leakage from the other stop, or
        # the coincident partial of a note that was never played) clears one bar but has
        # no supporting harmonics. So require harmonic support: at least TWO partials
        # above the presence floor. The escape hatch is a clearly DOMINANT fundamental —
        # a real high note (e.g. the top of a rolled chord) can have all its harmonics
        # collide with the lower stops (skipped above) or sit too high to matter, leaving
        # only a strong fundamental; leakage never produces one. The floor is the LOUDER
        # of the global noise and the LOCAL background, so a peak riding a loud
        # neighbour's skirt (a note adjacent to a played one, omitted) is rejected.
        # (Floors tuned on the synthetic bench; revalidate on real audio.)
        ref = max(noise, self._local_floor(spectrum, f_hz))
        floor = ref * CHORD_PRESENCE_RATIO
        supported = sum(w >= floor for w in weights) >= 2
        dominant = f_mag >= ref * CHORD_FUND_DOMINANT_RATIO
        if not (supported or dominant):
            return None

        ests = np.array(ests)
        weights = np.array(weights)
        order = np.argsort(ests)
        ests, weights = ests[order], weights[order]
        cutoff = weights.sum() / 2.0
        pick = int(np.searchsorted(np.cumsum(weights), cutoff))
        pick = min(pick, len(ests) - 1)
        return float(ests[pick])

    def _measure_hidden(self, spectrum, noise, f0, shared_hz, search, df) -> float | None:
        lobe_cents = 1200.0 * math.log2((shared_hz + GUARD_LOBE_BINS * df) / shared_hz)
        guard_cents = max(OCTAVE_SEP_CENTS, lobe_cents)
        _, shared_mag = self._refine_peak(spectrum, shared_hz, df, guard_cents)
        peak_hz, peak_mag = self._refine_peak(
            spectrum, f0, df, search, exclude_hz=shared_hz, exclude_cents=guard_cents
        )
        if (
            peak_hz is not None
            and peak_mag >= noise * CHORD_PRESENCE_RATIO
            and peak_mag >= OCTAVE_MIN_REL * shared_mag
        ):
            return peak_hz
        # No independent evidence of this voice — its energy is fully masked by the
        # lower stop's coincident partial (an in-tune octave/unison/twelfth, OR a voice
        # that was never played). From one channel those are indistinguishable. This
        # used to ABSTAIN (None), and the grader then marked the voice "missing" and
        # named a phantom neighbour — so a perfectly in-tune octave, a staple of
        # violin study, graded WORSE than one played 15 cents out (which the guard
        # band could resolve). Ken ruled the pair one event: hand back the partial it
        # hides under, flagged, and let the grader give the benefit of the doubt.
        #
        # The doubt has to have something to be about. MaskedVoice means "the energy
        # IS there, at shared_hz; one microphone just cannot say whose it is" (see
        # contract.py) — so the coincident partial itself must clear the presence
        # floor. When it does not, there is no energy at the only place this voice
        # could be hiding, and the one explanation left is that it was not played:
        # a twelfth or an octave with only the lower string bowed, on a muted tone
        # whose 3rd or 2nd harmonic sits under the floor, would otherwise have graded
        # its unplayed upper voice "in tune". The activation gate upstream cannot
        # catch this — it sums the lower voice's OTHER even partials, any one of which
        # clears it — so the partial is checked here, where it is measured.
        floor = max(noise, self._local_floor(spectrum, shared_hz)) * CHORD_PRESENCE_RATIO
        if shared_mag < floor:
            return None
        return MaskedVoice(shared_hz)

    def _local_floor(self, spectrum, f_hz, half_cents: float = 200.0) -> float:
        """Median spectral magnitude in a band around ``f_hz`` — the LOCAL background.

        A real fundamental towers over this; a peak riding the spectral SKIRT of a loud
        neighbour (the false-positive when a note adjacent to a played one is omitted)
        does not. Median over the whole band ignores the handful of real peaks in it, so
        a genuine neighbour a semitone away doesn't inflate the floor."""
        lo = f_hz * 2 ** (-half_cents / 1200.0)
        hi = f_hz * 2 ** (half_cents / 1200.0)
        # Contiguous band on the ascending freq axis -> slice by binary search.
        a = int(np.searchsorted(self._freqs, lo, "left"))
        b = int(np.searchsorted(self._freqs, hi, "right"))
        return float(np.median(spectrum[a:b])) if b > a else 0.0

    @staticmethod
    def _collides(freq, other_hzs) -> bool:
        for o in other_hzs:
            m = round(freq / o)
            if m >= 1 and abs(1200.0 * math.log2(freq / (m * o))) < COLLISION_CENTS:
                return True
        return False

    def _refine_peak(self, spectrum, ideal_hz, df, search_cents, exclude_hz=None,
                     exclude_cents=0.0, require_local_max=False):
        # self._freqs is strictly ascending (rfftfreq), so the [lo, hi] band is a
        # contiguous index range — find its bounds by binary search instead of
        # building a boolean mask over every bin. Selects the same indices, O(log n).
        freqs = self._freqs
        lo = ideal_hz * 2 ** (-search_cents / 1200.0)
        hi = ideal_hz * 2 ** (search_cents / 1200.0)
        a = int(np.searchsorted(freqs, lo, "left"))
        b = int(np.searchsorted(freqs, hi, "right"))
        if exclude_hz is not None:
            # Drop the [elo, ehi] sub-band (a shared partial): keep [a, ea) + [eb, b).
            elo = exclude_hz * 2 ** (-exclude_cents / 1200.0)
            ehi = exclude_hz * 2 ** (exclude_cents / 1200.0)
            ea = int(np.searchsorted(freqs, elo, "left"))
            eb = int(np.searchsorted(freqs, ehi, "right"))
            idx = np.concatenate((np.arange(a, min(b, ea)), np.arange(max(a, eb), b)))
        else:
            idx = np.arange(a, b)
        if idx.size == 0:
            return None, 0.0
        k = int(idx[np.argmax(spectrum[idx])])
        # A real note's fundamental is a genuine local MAXIMUM. When the strongest bin in
        # the band is the band's own edge climbing toward a louder neighbour outside it
        # (e.g. the skirt of another stop's harmonic), it isn't a peak — reject it so we
        # don't grade a neighbour's skirt as a note that was never played.
        if require_local_max and not (
            0 < k < len(spectrum) - 1
            and spectrum[k] >= spectrum[k - 1]
            and spectrum[k] >= spectrum[k + 1]
        ):
            return None, 0.0
        return self._parabolic(spectrum, k, df)

    def _parabolic(self, spectrum, k, df):
        if k <= 0 or k >= len(spectrum) - 1:
            return float(self._freqs[k]), float(spectrum[k])
        a = math.log(spectrum[k - 1] + 1e-12)
        b = math.log(spectrum[k] + 1e-12)
        c = math.log(spectrum[k + 1] + 1e-12)
        denom = a - 2 * b + c
        delta = 0.5 * (a - c) / denom if denom != 0 else 0.0
        delta = float(np.clip(delta, -0.5, 0.5))
        peak_hz = float(self._freqs[k] + delta * df)
        peak_mag = float(math.exp(b - 0.25 * (a - c) * delta))
        return peak_hz, peak_mag


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "samples/twinkle.wav"
    pts = analyze_audio(path)
    print(f"Detected {len(pts)} pitch points (showing every 20th):\n")
    for p in pts[::20]:
        print(f"  t={p.timestamp_ms:6} ms   {p.detected_hz:8.2f} Hz   conf {p.confidence}")
