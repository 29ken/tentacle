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

from .contract import PitchPoint
from .pitch_detectors import active_floor, detect_f0

# How often we measure pitch. 10 ms steps = 100 measurements per second.
HOP_MS = 10
CONFIDENCE_FLOOR = 0.5   # ignore measurements we are not at least this sure of
# Anything quieter than this many dB below the loudest moment counts as silence
# and gets trimmed off the front and back of the recording.
SILENCE_TOP_DB = 30
# How far from the local register a frame must be before we treat it as an
# octave error. ~1.9x leaves real melodic leaps (even a major 7th, ~1.89x)
# untouched but folds a true octave jump (2.0x) back into place.
OCTAVE_FOLD_RATIO = 1.9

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
OCTAVE_SEP_CENTS = 15        # guard band when separating an octave double stop
GUARD_LOBE_BINS = 2.5        # FFT main-lobe width to exclude around a shared peak
OCTAVE_MIN_REL = 0.1         # an upper octave must be >=10% of the shared peak
CHORD_EDGE_TRIM = 0.15       # ignore attack/release edges of the chord window
CHORD_EDGE_MAX_S = 0.05      # ...but trim at most this much (rolled chords speak low strings early)
CHORD_PRESENCE_RATIO = 4.0   # a real partial must stand this far above the noise

# --- TIME-AWARE chord analysis (3-4 note string chords) -------------------------
# A violin can't sound 3-4 strings at once: the bow rolls G->D->A->E, so notes
# start at different times and low strings often speak only briefly. Measuring one
# averaged spectrum over the whole chord would dilute or miss those brief low notes.
# Instead we locate WHEN each expected pitch sounds (a coarse spectrogram), then
# measure its pitch precisely over just that span. Simultaneous double stops still
# work — every note is active the whole window, so the span is the whole window.
ACT_NFFT = 4096            # spectrogram window (samples) for locating notes in time
ACT_HARMONICS = 4          # harmonics summed to gauge a note's presence over time
ACT_BAND_CENTS = 50        # half-width of the band summed around each harmonic
ACT_ON_FRAC = 0.35         # a note is "sounding" in frames above this x its own peak
ACT_PRESENCE_RATIO = 3.0   # peak activation must beat this x the spectrogram noise floor


def _read_audio(path: str):
    """Decode an audio file to (mono float32, sample_rate), robust to format.

    Prefers ``soundfile`` (libsndfile) — fast, no deprecation, and it covers WAV /
    FLAC / OGG / (newer) MP3. Only when that can't read the file (e.g. M4A / WebM /
    some MP3s) do we fall back to librosa's audioread path, with its planned-removal
    FutureWarning suppressed since it's informational, not an error.
    """
    import warnings

    import soundfile as sf

    try:
        y, sr = sf.read(path, dtype="float32", always_2d=False)
        if getattr(y, "ndim", 1) > 1:
            y = y.mean(axis=1)
        return np.asarray(y, dtype=np.float32), int(sr)
    except Exception:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            y, sr = librosa.load(path, sr=None, mono=True)
        return np.asarray(y, dtype=np.float32), int(sr)


@functools.lru_cache(maxsize=4)
def _load_trimmed_cached(wav_path: str, _mtime: float):
    y, sr = _read_audio(wav_path)
    y, _ = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)
    return y, sr


def load_trimmed(wav_path: str):
    """Load a recording as mono and trim leading/trailing silence.

    Every stage that reads the audio (pitch detection, onsets, chord analysis)
    goes through here so they share the SAME zero point — the first real note sits
    at t=0 for all of them. Decoding is the slow part and each analysis loads the
    same file 2-3x, so the result is memoised (keyed by path + mtime, so an edited
    file re-decodes). Callers must not mutate the returned array; none do.
    """
    return _load_trimmed_cached(wav_path, os.path.getmtime(wav_path))


def clear_decoded_audio_cache() -> None:
    """Free the decoded-audio memo (multi-MB float arrays per take).

    The cache exists so one request's pipeline stages share a single decode;
    uploads land at unique temp paths, so entries are useless once the request
    ends — but would otherwise pin the last few takes in RAM indefinitely. The
    upload endpoints call this in their ``finally``. A concurrent request losing
    its entry mid-flight just re-decodes (slower, never wrong).
    """
    _load_trimmed_cached.cache_clear()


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
        y, sr = _read_audio(wav_path)
        if y.size == 0 or not sr:
            return 0.0
        _, idx = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)
        return float(idx[0]) / sr * 1000.0
    except Exception:  # noqa: BLE001 - a cursor anchor must never fail the grade
        return 0.0


def detect_pitch(y: np.ndarray, sr: int, engine: str | None = None):
    """Return (frequencies_hz, confidences, hop_seconds).

    Delegates the actual f0 estimation to ``pitch_detectors`` so the engine is
    swappable (fast YIN by default; pYIN or CREPE when chosen + available).
    ``engine`` is an optional per-request override. Everything downstream —
    vibrato smoothing, octave fixing, alignment, chord analysis — consumes this
    same shape unchanged.
    """
    hop_length = int(sr * HOP_MS / 1000)
    freqs, confs = detect_f0(y, sr, hop_length, engine)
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


def analyze_audio(wav_path: str, engine: str | None = None) -> list[PitchPoint]:
    """Full audio pipeline: load -> trim silence -> detect -> de-octave -> smooth.

    ``engine`` is an optional per-request detector override (the client's dropdown);
    when None the env-configured engine is used.
    """
    y, sr = load_trimmed(wav_path)

    freqs, confs, hop_seconds = detect_pitch(y, sr, engine)
    freqs = fix_octave_jumps(freqs)
    freqs = smooth_vibrato(freqs)

    floor = active_floor(engine)  # engine-appropriate voicing gate (YIN=energy, pYIN=prob)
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


# --- recording quality (bad-take detection) ---------------------------------
CLIP_PEAK = 0.99        # samples reaching this = clipping / distortion
QUIET_PEAK = 0.03       # peak below this (~ -30 dBFS) = far too quiet to trust
MIN_SOUND_S = 0.4       # less playing than this after trimming = nothing captured


def audio_quality(wav_path: str) -> list[str]:
    """Flag recordings that can't be graded reliably, so the app can ask for a
    re-record instead of trusting the result. Returns human-readable warnings.
    (Adapted from 29ken/main-tentacles.)"""
    y, sr = _read_audio(wav_path)
    if y.size == 0:
        return ["The recording is empty."]
    msgs: list[str] = []
    peak = float(np.max(np.abs(y)))
    if peak >= CLIP_PEAK:
        msgs.append("Recording is clipping (too loud / distorted) — move the mic back or play softer.")
    elif peak < QUIET_PEAK:
        msgs.append("Recording is very quiet — move the mic closer or play louder.")
    trimmed, _ = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)
    if len(trimmed) / sr < MIN_SOUND_S:
        msgs.append("Almost no sound captured — did the recording pick up your playing?")
    return msgs


def detect_onsets(wav_path: str) -> list[float]:
    """Times (ms) where notes actually begin, sharing analyze_audio's zero point.

    Tuned for bowed strings: onsets are soft and vibrato modulates spectral energy,
    so the default detector both misses gentle bow-changes and fires spuriously
    mid-note. A MEDIAN-aggregated onset-strength envelope (instead of the default
    mean) suppresses the vibrato wobble, a finer hop sharpens the timing, and
    backtracking snaps each onset to the preceding energy trough so a note's window
    starts at its true attack.
    """
    y, sr = load_trimmed(wav_path)
    hop = 256  # ~12 ms onset resolution (finer than librosa's 512 default)
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop, aggregate=np.median)
    onset_frames = librosa.onset.onset_detect(
        onset_envelope=env, sr=sr, hop_length=hop, backtrack=True,
    )
    onset_times = librosa.frames_to_time(onset_frames, sr=sr, hop_length=hop)
    return [float(t * 1000.0) for t in onset_times]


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
        spectrum = np.abs(np.fft.rfft(seg * np.hanning(n)))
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
            band = ((freqs >= fh * 2 ** (-ACT_BAND_CENTS / 1200.0)) &
                    (freqs <= fh * 2 ** (ACT_BAND_CENTS / 1200.0)))
            if band.any():
                act += S[band, :].max(axis=0)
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

    def measure(self, start_ms: float, end_ms: float, target_hzs: list[float]) -> list[float | None]:
        """Detected Hz (or None) for each expected pitch in this chord window.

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
        seg = self._y[a:b]
        S, sfreqs, hop = self._spectrogram(seg)
        sg_noise = float(np.median(S)) + 1e-12
        nf = min(ACT_NFFT, len(seg))

        # Measure low note first so its fundamental is known when a higher note
        # hides in its harmonics (the octave/unison case). target_hzs are low-first.
        measured: list[float | None] = []
        lower_funds: list[float] = []
        for i, f0 in enumerate(target_hzs):
            frames = self._active_frames(self._activation(S, sfreqs, f0), sg_noise)
            if frames is None:
                measured.append(None)
                continue
            f_lo, f_hi = frames
            sub = seg[f_lo * hop: min(len(seg), f_hi * hop + nf)]
            if len(sub) < CHORD_MIN_SAMPLES:     # span too brief -> use whole window
                sub = seg
            spectrum = self._spectrum_of(sub)
            noise = float(np.median(spectrum)) + 1e-12
            others = target_hzs[:i] + target_hzs[i + 1:]
            val = self._measure_one(spectrum, noise, f0, others, lower_funds)
            measured.append(val)
            if val is not None:
                lower_funds.append(val)
        return measured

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

        f_hz, f_mag = self._refine_peak(spectrum, f0, df, search)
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

        if max(weights) < noise * CHORD_PRESENCE_RATIO:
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
        return float(shared_hz)

    @staticmethod
    def _collides(freq, other_hzs) -> bool:
        for o in other_hzs:
            m = round(freq / o)
            if m >= 1 and abs(1200.0 * math.log2(freq / (m * o))) < COLLISION_CENTS:
                return True
        return False

    def _refine_peak(self, spectrum, ideal_hz, df, search_cents, exclude_hz=None, exclude_cents=0.0):
        lo = ideal_hz * 2 ** (-search_cents / 1200.0)
        hi = ideal_hz * 2 ** (search_cents / 1200.0)
        in_range = (self._freqs >= lo) & (self._freqs <= hi)
        if exclude_hz is not None:
            elo = exclude_hz * 2 ** (-exclude_cents / 1200.0)
            ehi = exclude_hz * 2 ** (exclude_cents / 1200.0)
            in_range &= (self._freqs < elo) | (self._freqs > ehi)
        idx = np.where(in_range)[0]
        if len(idx) == 0:
            return None, 0.0
        k = int(idx[np.argmax(spectrum[idx])])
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
