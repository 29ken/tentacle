"""Split a single MusicXML score into its movements / dance sections.

Many real-world scores ship a whole multi-movement work — a Bach partita, a
sonata, a suite — as ONE ``score-partwise`` file with the dances concatenated
back-to-back. MusicXML has no formal "movement break" element, so the boundary
has to be recovered from the engraving. Measured against the public-domain Bach
solo-violin set (BWV 1001/1004/1006), the reliable boundary signal is:

    a movement ends with a FINAL barline, and the next movement opens with a
    fresh TEMPO marking.

That ``tempo-after-final-barline`` rule (plus the implicit movement at measure 0)
reproduced the exact movement counts — 4, 5, 7 — on all three works. The bold
heading text expression ("Allemanda", "Preludio", "Adagio", …) sitting at each
boundary supplies the *name*; matching names back to the structural boundaries
drops the occasional stray bold annotation.

Two fallbacks cover scores that lack tempo markings: per-movement measure-number
resets, then the bold heading positions themselves. A score with a single
detected section is returned unsplit (``is_multi_movement`` is False).

This is offline tooling (run at ingest time), so the music21 dependency and its
parse cost are acceptable here — the request path never calls it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# Dance / form names and Italian tempo terms that head a movement. Used only to
# *validate* candidate heading text so incidental bold annotations ("arpeggio",
# ".8", a fingering) don't get mistaken for a movement title. Lowercased,
# accent-folded before matching; multi-word titles ("Gavotte en Rondeau") match
# on their first token.
_MOVEMENT_WORDS = {
    # dances / forms
    "prelude", "preludio", "praludium", "allemande", "allemanda", "courante",
    "corrente", "sarabande", "sarabanda", "gigue", "giga", "gavotte", "bourree",
    "menuet", "minuet", "minuetto", "loure", "chaconne", "ciaccona", "passacaglia",
    "rondeau", "rondo", "air", "double", "fugue", "fuga", "scherzo", "capriccio",
    "polonaise", "passepied", "badinerie", "siciliana", "siciliano", "aria",
    "entree", "ouverture", "overture", "intrada", "burlesca",
    # Italian/German tempo terms that title sonata movements
    "adagio", "allegro", "allegretto", "andante", "andantino", "presto",
    "prestissimo", "largo", "larghetto", "lento", "vivace", "grave", "moderato",
    "affettuoso", "cantabile", "maestoso", "tempo",
}

# The pure-tempo subset of the above. When a movement heading carries both a form
# name and a tempo (Bach's "Fuga" with an "Allegro" marking), the form name is the
# real title, so dance/form words outrank bare tempo words during naming.
_TEMPO_WORDS = {
    "adagio", "allegro", "allegretto", "andante", "andantino", "presto",
    "prestissimo", "largo", "larghetto", "lento", "vivace", "grave", "moderato",
    "affettuoso", "cantabile", "maestoso", "tempo",
}

_ACCENTS = str.maketrans("àáâäãåèéêëìíîïòóôöõùúûüçñ", "aaaaaaeeeeiiiiooooouuuucn")


def _fold(s: str) -> str:
    return s.strip().lower().translate(_ACCENTS)


def _looks_like_title(text: str) -> bool:
    """A short, mostly-alphabetic string that names a movement.

    Accepts known dance/tempo vocabulary, or any short title-ish phrase
    ("Gavotte en Rondeau", "Fuga (Allegro)") while rejecting junk like ".8" or a
    lone number.
    """
    t = text.strip()
    if not t or len(t) > 40:
        return False
    folded = _fold(re.sub(r"[^\w\s].*$", "", t))  # drop trailing "(Allegro)", "I", etc.
    first = folded.split()[0] if folded.split() else ""
    if first in _MOVEMENT_WORDS:
        return True
    # Generic: at least 3 letters and majority alphabetic (rejects ".8", "12").
    letters = sum(c.isalpha() for c in t)
    return letters >= 3 and letters >= len(t.replace(" ", "")) * 0.6


@dataclass
class Movement:
    index: int          # 0-based movement order
    name: str           # recovered title, or "Movement N"
    start_measure: int  # 0-based measure index in the source part
    end_measure: int    # inclusive 0-based measure index
    musicxml: str | None = None  # standalone MusicXML for this movement (when sliced)


def _measures(score):
    part = score.parts[0] if getattr(score, "parts", None) and len(score.parts) else score
    return list(part.getElementsByClass("Measure"))


def _title_rank(text: str) -> int:
    """How strongly a candidate reads as a movement title: form > generic > tempo."""
    first = _fold(re.sub(r"[^\w\s].*$", "", text)).split()
    first = first[0] if first else ""
    if first in _MOVEMENT_WORDS and first not in _TEMPO_WORDS:
        return 2  # a dance/form name ("Fuga", "Gavotte", "Sarabanda")
    if first in _TEMPO_WORDS:
        return 0  # a bare tempo marking ("Allegro") — weakest
    return 1      # some other short title-ish phrase


def _heading_text(measure):
    """The most title-like bold/large text expression in a measure, else None.

    When several qualify (e.g. a bold "Fuga" next to a bold "Allegro" tempo), the
    higher-ranked one wins; ties keep the first, which is where engravers place the
    heading.
    """
    best = None
    best_rank = -1
    for te in measure.getElementsByClass("TextExpression"):
        content = (te.content or "").strip().rstrip("\n").strip()
        if not content:
            continue
        bold = getattr(te.style, "fontWeight", None) == "bold"
        try:
            size = float(getattr(te.style, "fontSize", 0) or 0)
        except (TypeError, ValueError):
            size = 0.0
        if (bold or size >= 11) and _looks_like_title(content):
            rank = _title_rank(content)
            if rank > best_rank:
                best, best_rank = content, rank
    return best


def detect_movements(score) -> list[Movement]:
    """Find movement boundaries in a parsed music21 score.

    Returns one Movement per detected section (no ``musicxml`` populated). A
    single-section result means the score is a single movement.
    """
    measures = _measures(score)
    n = len(measures)
    if n == 0:
        return [Movement(0, "Movement 1", 0, -1)]

    # --- primary signal: tempo marking that opens a measure right after a final barline
    starts: list[int] = [0]
    prev_final = False
    for i in range(1, n):
        has_tempo = len(measures[i].getElementsByClass("MetronomeMark")) > 0
        if has_tempo and prev_final:
            starts.append(i)
        rb = measures[i - 1].rightBarline
        prev_final = bool(rb and rb.type in ("final", "light-heavy"))

    # --- fallback 1: measure-number resets (numbering restarts each movement)
    if len(starts) < 2:
        starts = [0]
        prev_num = measures[0].measureNumber
        for i in range(1, n):
            num = measures[i].measureNumber
            if num is not None and prev_num is not None and num <= prev_num and num <= 1:
                starts.append(i)
            prev_num = num

    # --- fallback 2: bold heading positions
    if len(starts) < 2:
        starts = sorted({0, *(i for i, m in enumerate(measures) if _heading_text(m))})

    starts = sorted(set(starts))

    movements: list[Movement] = []
    for idx, start in enumerate(starts):
        end = (starts[idx + 1] - 1) if idx + 1 < len(starts) else (n - 1)
        # name: look at the start measure and its immediate neighbours for a heading
        name = None
        for probe in (start, start + 1, start - 1):
            if 0 <= probe < n:
                name = _heading_text(measures[probe])
                if name:
                    break
        movements.append(
            Movement(idx, name or f"Movement {idx + 1}", start, end)
        )
    return movements


def _score_to_musicxml(score) -> str:
    from music21.musicxml import m21ToXml

    return m21ToXml.GeneralObjectExporter(score).parse().decode("utf-8")


def split_movements(musicxml: str, *, emit_xml: bool = True) -> list[Movement]:
    """Parse MusicXML text and split it into movements.

    With ``emit_xml`` (default) each returned Movement carries standalone
    ``musicxml`` — measures sliced by index (so per-movement number resets don't
    matter), with clef/key/time/instrument context carried onto the first measure
    by music21's ``.measures()``. The work title is preserved; the section name
    becomes that movement's ``movement-title``.
    """
    from music21 import converter

    score = converter.parse(musicxml, format="musicxml")
    movements = detect_movements(score)

    if emit_xml:
        work_title = score.metadata.title if score.metadata else None
        single = len(movements) == 1
        for mv in movements:
            if single:
                sub = score  # no need to copy/slice an already-single movement
            else:
                sub = score.measures(mv.start_measure, mv.end_measure, indicesNotNumbers=True)
            if sub.metadata is None:
                from music21 import metadata as m21meta

                sub.insert(0, m21meta.Metadata())
            if work_title:
                sub.metadata.title = work_title
            sub.metadata.movementName = mv.name
            sub.metadata.movementNumber = str(mv.index + 1)
            mv.musicxml = _score_to_musicxml(sub)
    return movements


def is_multi_movement(musicxml: str) -> bool:
    from music21 import converter

    return len(detect_movements(converter.parse(musicxml, format="musicxml"))) > 1


_BOLD_WORDS_RE = re.compile(
    r'<words\b[^>]*font-weight="bold"[^>]*>\s*([^<]+?)\s*</words>', re.IGNORECASE
)
_TEMPO_RE = re.compile(r"<sound\b[^>]*\btempo=", re.IGNORECASE)
_FINAL_BAR_RE = re.compile(r"<bar-style>\s*light-heavy\s*</bar-style>", re.IGNORECASE)


def looks_multi_movement_xml(xml: str) -> bool:
    """Cheap string-only pre-check, so ingest only pays the music21 parse on
    plausibly-multi-movement files. Two independent signals — bold movement
    headings, or repeated tempo+final-barline structure — keep ordinary songs
    (one final barline, no heading) from ever invoking the splitter. Authoritative
    detection is still ``detect_movements``; this only gates whether to run it.
    """
    headings = sum(1 for m in _BOLD_WORDS_RE.finditer(xml) if _looks_like_title(m.group(1)))
    if headings >= 2:
        return True
    return len(_TEMPO_RE.findall(xml)) >= 2 and len(_FINAL_BAR_RE.findall(xml)) >= 2


_NOTE_RE = re.compile(r"<note\b", re.IGNORECASE)


def split_to_files(xml: str, out_dir, stem: str) -> list[dict]:
    """Split a multi-movement MusicXML and write each movement to its own file.

    Each movement is materialised as ``{stem}_movN.musicxml`` under ``out_dir`` so
    the catalog/serve path treats it as an ordinary single-movement score (no
    serve-time slicing). Returns one metadata dict per movement
    (``movement_number``, ``movement_name``, ``filename``, ``n_notes``), or ``[]``
    when the score turns out to be a single movement (caller indexes it as-is).
    """
    from pathlib import Path

    movements = split_movements(xml, emit_xml=True)
    if len(movements) <= 1:
        return []
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    result = []
    for mv in movements:
        filename = f"{stem}_mov{mv.index + 1}.musicxml"
        (out / filename).write_text(mv.musicxml or "", encoding="utf-8")
        result.append(
            {
                "movement_number": mv.index + 1,
                "movement_name": mv.name,
                "filename": filename,
                "n_notes": len(_NOTE_RE.findall(mv.musicxml or "")),
            }
        )
    return result


def _main(argv: list[str] | None = None) -> int:
    import argparse

    from .mxl import read_mxl

    ap = argparse.ArgumentParser(description="Detect/split movements in a MusicXML or .mxl file.")
    ap.add_argument("path")
    ap.add_argument("--emit", action="store_true", help="also write each movement to <stem>_movN.musicxml")
    args = ap.parse_args(argv)

    text = read_mxl(args.path) if args.path.lower().endswith(".mxl") else open(args.path, encoding="utf-8").read()
    movements = split_movements(text, emit_xml=args.emit)
    print(f"{len(movements)} movement(s):")
    for mv in movements:
        span = f"m{mv.start_measure}-{mv.end_measure}"
        print(f"  {mv.index + 1}. {mv.name}  ({span})")
        if args.emit and mv.musicxml:
            from pathlib import Path

            out = Path(args.path).with_suffix("").as_posix() + f"_mov{mv.index + 1}.musicxml"
            Path(out).write_text(mv.musicxml, encoding="utf-8")
            print(f"     -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
