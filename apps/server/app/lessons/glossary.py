"""String-playing vocabulary — fed to the transcriber as custom vocabulary and
to the LLM as the domain it should trust when correcting misheard terms.

These are the words generic speech-to-text mangles most ("sul G" -> "soul gee",
"spiccato" -> "speak cato"). Curated, not exhaustive; extend as needed. Standard
Italian/French/German performance terms are included because teachers use them
across languages anyway — which also helps the multilingual pass.
"""

# Kept flat for the transcriber's custom-vocabulary list; grouped only in comments.
STRING_TERMS: list[str] = [
    # Bowing / right hand
    "détaché", "legato", "staccato", "spiccato", "sautillé", "martelé", "ricochet",
    "collé", "portato", "louré", "col legno", "sul ponticello", "sul tasto",
    "flautando", "up-bow", "down-bow", "at the frog", "at the tip", "whole bow",
    "upper half", "lower half", "bow distribution", "bow speed", "bow pressure",
    "contact point", "string crossing", "retake", "circular bowing",
    # Strings / left hand
    "sul G", "sul D", "sul A", "sul E", "on the G string", "on the D string",
    "shifting", "shift", "position", "first position", "third position",
    "fifth position", "half position", "extension", "vibrato", "portamento",
    "glissando", "harmonic", "natural harmonic", "artificial harmonic",
    "double stop", "double stops", "fingered octaves", "trill", "open string",
    # Intonation / musicianship
    "intonation", "sharp", "flat", "in tune", "just intonation", "expressive intonation",
    "leading tone", "tonic", "dominant", "arpeggio", "scale", "chromatic",
    # Expression / dynamics
    "crescendo", "decrescendo", "diminuendo", "pianissimo", "fortissimo",
    "mezzo piano", "mezzo forte", "sforzando", "tenuto", "accent", "phrasing",
    "rubato", "ritardando", "accelerando", "a tempo", "cantabile", "espressivo",
    # Instrument
    "bridge", "fingerboard", "soundpost", "rosin", "mute", "chin rest", "scroll",
]

# A compact hint string for the transcriber's prompt / the LLM system context.
GLOSSARY_HINT = (
    "Violin/string-instrument lesson. Expect performance terms such as: "
    + ", ".join(STRING_TERMS[:40]) + ", etc."
)
