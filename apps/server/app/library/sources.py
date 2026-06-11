"""Registry of the sheet-music sources listed at musicxml.com/music-in-musicxml.

This catalogs **every** source on that page with an honest, machine-readable status
so nothing is silently dropped. Status decides how (or whether) a source becomes a
library provider:

  ``integrated`` — already wired as a provider/ingester elsewhere (don't re-add).
  ``git``        — public-domain symbolic scores in a git repo that ``ingest_folder``
                   reads directly (MusicXML/Humdrum/MEI). **We register a FolderProvider
                   preset for these and ``download_source`` can clone them.**
  ``musescore``  — git repo of MuseScore ``.mscx``; needs the MuseScore CLI to export
                   MusicXML first (like OpenScore). Listed, not auto-registered.
  ``api``        — a live web API (e.g. MediaWiki) we *could* wrap in a provider but
                   haven't yet; recommended next adds.
  ``discovery``  — links out; not symbolic MusicXML we can render/score (e.g. IMSLP PDFs).
  ``scrape``     — free MusicXML but only per-page (no bulk download/API); a bespoke
                   scraper each, generally small.
  ``paid``       — subscription/commercial; ToS forbids bulk ingest.
  ``non_xml``    — not MusicXML at all (e.g. Finale-only).

Only ``git`` sources are turned into working presets here — those are the ones that
are public-domain, bulk-downloadable, and ingest with no extra tooling. The rest are
documented (surfaced via ``GET /library/sources``) with the reason they aren't auto-added.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Source:
    name: str            # short id / preset key
    title: str           # display name
    url: str             # the page's link
    status: str          # integrated|git|musescore|api|discovery|scrape|paid|non_xml
    license: str
    formats: tuple[str, ...]
    repo: str | None = None        # git clone URL (git / musescore sources)
    recursive: bool = False        # clone with submodules
    note: str = ""

    @property
    def ingestable(self) -> bool:
        """True if ``download_source`` + ``ingest_folder`` can populate it as-is."""
        return self.status == "git" and self.repo is not None


# Every source on musicxml.com/music-in-musicxml, in page order.
SOURCES: tuple[Source, ...] = (
    Source("musicalion", "Musicalion", "https://www.musicalion.com/", "paid",
           "subscription", ("musicxml", "pdf", "midi"),
           note="€29/yr; 56k+ MusicXML but ToS forbids bulk ingest."),
    Source("musescore_com", "MuseScore.com", "https://musescore.com/sheetmusic", "paid",
           "mixed/copyright", ("mscz", "musicxml", "pdf", "midi"),
           note="1.5M user uploads, no usable API. The public-domain slice is the "
                "already-integrated PDMX dataset."),
    Source("imslp", "IMSLP (Petrucci)", "https://imslp.org/wiki/Main_Page", "integrated",
           "public domain", ("pdf",),
           note="Already wired as the live `imslp` discovery provider — PDF scans, not "
                "symbolic MusicXML."),
    Source("cpdl", "Choral Public Domain Library", "https://www.cpdl.org/wiki/", "api",
           "public domain", ("musicxml", "finale", "pdf"),
           note="~43k PD choral via MediaWiki API; a growing share has MusicXML. The "
                "biggest unbuilt add — would need a live provider like IMSLP's."),
    Source("icking", "Werner Icking Music Archive", "https://icking-music-archive.org/",
           "discovery", "free", ("pdf", "musicxml", "finale", "capella"),
           note="Merged into IMSLP; some MusicXML but no bulk index."),
    Source("openscore", "OpenScore", "https://musescore.com/openscore", "integrated",
           "CC0", ("mscx", "musicxml"),
           note="Already a registered preset; fetch via `download_openscore` (MuseScore CLI)."),
    Source("josquin", "Josquin Research Project", "https://josquin.stanford.edu/", "git",
           "open access", ("krn",), repo="https://github.com/josquin-research-project/jrp-scores",
           note="~760 Renaissance works in Humdrum **kern (music21 converts to MusicXML)."),
    Source("hymnary", "Hymnary.org", "https://hymnary.org", "scrape",
           "mixed", ("musicxml", "pdf", "midi"),
           note="Large hymn-tune set but per-item only; no bulk download/API."),
    Source("ponchielli", "Band Music of Ponchielli", "https://www.shsu.edu/academics/music/ponchielli/",
           "scrape", "open", ("musicxml", "pdf", "mp3"),
           note="Small critical edition; per-file links."),
    Source("folkopedia", "Full English @ Folkopedia",
           "https://folkopedia.info/wiki/Full_English_Transcription_Programme", "scrape",
           "mixed", ("musicxml", "pdf", "midi"), note="English folk transcriptions; wiki, no bulk."),
    Source("neuma", "NEUMA", "http://neuma.huma-num.fr/", "api",
           "open", ("musicxml", "pdf", "png"),
           note="French 17–19c corpora; has a REST API — a possible future provider."),
    Source("symbtr", "SymbTr (Turkish Makam)", "https://github.com/MTG/SymbTr", "git",
           "open source", ("musicxml", "midi"), repo="https://github.com/MTG/SymbTr",
           note="~2,200 monophonic makam pieces as MusicXML (microtonal)."),
    Source("visaudio", "Visaudio Designs", "http://visaud.io", "paid",
           "commercial", ("musicxml", "sibelius"), note="Paid marching-band/percussion designs."),
    Source("yourscore", "YourScore", "https://yourscoremusic.com/", "paid",
           "commercial", ("musicxml", "pdf"), note="Paid arrangements for young groups."),
    Source("lamadeguido", "La mà de guido", "http://www.lamadeguido.com/", "paid",
           "commercial", ("musicxml", "pdf"), note="Publisher selling MusicXML; not free/PD."),
    Source("lusthof", "Lusthof der Muziek", "https://lusthof-der-muziek.blogspot.com/", "scrape",
           "public domain", ("musicxml",), note="PD Flanders/Netherlands; blog with per-file links."),
    Source("folkoteca", "Folkoteca Galega", "https://www.folkotecagalega.com/", "scrape",
           "free", ("musicxml", "pdf", "midi"), note="Galician folk; per-file, no bulk."),
    Source("gutenberg", "Project Gutenberg Sheet Music", "https://www.gutenberg.org/browse/categories/4",
           "scrape", "public domain", ("musicxml",),
           note="~30 PD scores incl. the Beethoven string quartets; per-ebook download, no bulk API."),
    Source("guitarloot", "Guitar Loot", "https://guitarloot.org.uk/", "scrape",
           "free", ("musicxml", "pdf", "midi"), note="Classical-guitar Renaissance/Baroque; per-file."),
    Source("newhymns", "New Hymns for Worship", "http://www.newhymns.org/", "scrape",
           "free", ("musicxml",), note="Small set of original hymns; per-file."),
    Source("hymnscarols", "Hymns and Carols of Christmas", "http://hymnsandcarolsofchristmas.com/",
           "scrape", "free", ("musicxml",), note="Carol MusicXML collection; per-file."),
    Source("hausmusik", "Hausmusik", "http://www.hausmusik.ch/", "scrape",
           "free", ("musicxml",), note="Mixed free scores; per-file."),
    Source("asap", "ASAP (Aligned Scores & Performances)",
           "https://github.com/fosfrancesco/asap-dataset", "git", "open",
           ("musicxml",), repo="https://github.com/fosfrancesco/asap-dataset",
           note="222 Western classical **piano** scores in MusicXML (aligned to recordings)."),
    Source("mozart_sonatas", "Mozart Piano Sonatas (DCML)",
           "https://github.com/DCMLab/mozart_piano_sonatas", "musescore", "CC-BY",
           ("mscx", "musicxml"), repo="https://github.com/DCMLab/mozart_piano_sonatas",
           note="18 sonatas as MuseScore `.mscx`; needs the MuseScore CLI to export MusicXML."),
    Source("seils", "SEILS Dataset", "https://github.com/SEILSdataset/SEILSdataset", "git",
           "open", ("mei", "musicxml"), repo="https://github.com/SEILSdataset/SEILSdataset",
           note="30 16th-c. Italian madrigals (5 voices) as MEI + MusicXML."),
    Source("jingju", "Jingju Music Scores", "https://compmusic.upf.edu/node/348", "scrape",
           "research", ("musicxml",), note="92 Beijing-opera scores; request/per-file."),
    Source("lifeway", "LifeWay Worship", "https://worship.lifeway.com/", "paid",
           "commercial", ("finale",), note="Paid Christian worship; Finale orchestral files."),
    Source("oliverseely", "Oliver Seely's Clarinet Page", "http://oliver-seely.woodwind.org/",
           "non_xml", "free", ("finale",), note="150+ clarinet scores in Finale, not MusicXML."),
)

BY_NAME: dict[str, Source] = {s.name: s for s in SOURCES}

# Git sources we turn into working FolderProvider presets + can clone automatically.
GIT_SOURCES: dict[str, Source] = {s.name: s for s in SOURCES if s.ingestable}
FOLDER_PRESETS: tuple[str, ...] = tuple(GIT_SOURCES)


def by_name(name: str) -> Source | None:
    return BY_NAME.get(name)
