"""Lesson pipeline data shapes (plain dataclasses -> JSON)."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field


@dataclass
class TranscriptSegment:
    """One utterance from the transcriber, timestamped so the client can jump the
    audio to the moment a note refers to."""

    start_s: float
    end_s: float
    text: str
    language: str = ""     # detected language for this segment (code-switching aware)
    speaker: str = ""      # diarization id ("0", "1", … per speaker) when available, else "";
                           # the client maps distinct ids to Person A/B/… in order of appearance

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Transcript:
    """Raw transcription result before LLM cleanup."""

    text: str                                   # full concatenated transcript
    segments: list[TranscriptSegment] = field(default_factory=list)
    languages: list[str] = field(default_factory=list)   # all languages detected
    provider: str = ""                          # "gladia@v2", …
    # True audio length when the provider reports it; 0.0 = unknown. The last
    # utterance's end UNDERSTATES a lesson that ends with playing, so this is
    # what lets the client show (and replay) the trailing passage.
    duration_s: float = 0.0

    def to_dict(self) -> dict:
        return {"text": self.text,
                "segments": [s.to_dict() for s in self.segments],
                "languages": self.languages,
                "provider": self.provider}


@dataclass
class LessonSummary:
    """The LLM's structured read of the lesson."""

    # The transcript after musical-term correction; SAME languages as spoken.
    corrected_transcript: str = ""
    headline: str = ""                          # one-line "what this lesson was about"
    topics: list[str] = field(default_factory=list)          # key things covered
    teacher_feedback: list[str] = field(default_factory=list)  # what the teacher said to fix
    practice_checklist: list[str] = field(default_factory=list)  # homework, actionable
    pieces: list[str] = field(default_factory=list)          # works/composers mentioned
    terms: list[str] = field(default_factory=list)           # musical terms detected (sul G, …)
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class LessonResult:
    """Everything the /lessons/process endpoint returns for one lesson."""

    transcript: Transcript
    summary: LessonSummary
    duration_s: float = 0.0

    def to_dict(self) -> dict:
        return {"transcript": self.transcript.to_dict(),
                "summary": self.summary.to_dict(),
                "duration_s": self.duration_s}
