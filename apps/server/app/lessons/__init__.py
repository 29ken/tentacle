"""Lessons — record a music lesson, transcribe it (multilingual, code-switching),
and summarize it with an LLM.

A standalone feature today: the client records/uploads audio, the server runs a
two-stage pipeline and returns {transcript, summary}, and the client stores the
result locally. It is deliberately NOT wired into the Student Model yet — but
every processed lesson is shaped so a future ``TranscriptExtractor`` can fold it
in (teacher-sourced observations), and the raw transcript is kept so a rebuild
re-mines it retroactively.

Pipeline:

    audio  ->  transcribe (Gladia: 100+ languages, native code-switching, a
               string-glossary as custom vocabulary)        -> raw transcript
           ->  correct + summarize (Claude: fix misheard musical terms using
               domain knowledge, PRESERVE the spoken languages, then structure
               the summary)                                  -> LessonResult

Both stages are behind small adapters (see ``transcribe``/``summarize``) so the
provider is swappable by config, and both degrade with a clear error — never a
crash — when their API key is absent.
"""
