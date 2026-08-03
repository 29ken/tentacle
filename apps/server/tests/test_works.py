"""Tests for inter-file work grouping.

Every string here is copied from the deployed PDMX catalog or from a real file's
credits — the dirt is the point, so none of it is invented.
"""

from __future__ import annotations

import pytest

from app.library import works


# --- composer identity -------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected",
    [
        # Role credits glued on with no separator — the reason we cut on the role
        # word rather than on punctuation.
        ("Niccolò PaganiniArr. Henry Miller", "niccolo paganini"),
        ("béla bartókrevised and arranged", "bela bartok"),
        # Life dates, parenthesised and not; the second lost its dash at ingest.
        ("Niccolo Paganini (1782-1840)", "niccolo paganini"),
        ("Jean-Baptiste Duvernoy c. 1802 c. 1880", "jean-baptiste duvernoy"),
        ("Matteo Carcassi (1792 -1853)", "matteo carcassi"),
        ("Franz Liszt.", "franz liszt"),
        ("Niccolò Paganini / Franz Liszt", "niccolo paganini"),
        ("Bartók, Béla", "bela bartok"),
        ("", ""),
        (None, ""),
    ],
)
def test_canonical_composer(raw, expected):
    assert works.canonical_composer(raw) == expected


def test_accent_spellings_agree():
    assert works.canonical_composer("Niccolò Paganini") == works.canonical_composer(
        "Niccolo Paganini"
    )


# --- work identity -----------------------------------------------------------


def test_catalogue_number_keys_across_disagreeing_composers():
    """A catalogue number is globally unique, so it outranks the composer field —
    which is what rescues the S.141 rows filed under two different creators."""
    a = works.work_ref("Grandes études de Paganini S.141", "Niccolò Paganini / Franz Liszt")
    b = works.work_ref("Grandes études de Paganini S.141", "Franz Liszt.")
    assert a and b and a.key == b.key == "cat:s141"


def test_opus_keys_with_composer():
    a = works.work_ref("24 Caprices for Solo Violin Op. 1", "Niccolò Paganini")
    b = works.work_ref("24 Caprices for Solo Violin Op. 1", "Niccolo Paganini (1782-1840)")
    assert a and b and a.key == b.key == "niccolo paganini|op1"


def test_same_opus_different_composers_stay_apart():
    a = works.work_ref("Etudes Op. 60", "Matteo Carcassi")
    b = works.work_ref("Studies Op. 60", "Fernando Sor")
    assert a and b and a.key != b.key


def test_single_letter_siglum_needs_its_dot():
    """A bare "S 141" is more likely prose than a Searle number."""
    assert works.work_ref("Something S 141", "X") is None
    ref = works.work_ref("Grandes études S.141", "X")
    assert ref and ref.key == "cat:s141"


def test_standalone_piece_is_not_a_work():
    assert works.work_ref("Happy Birthday To You", "Misc Traditional") is None
    assert works.work_ref("Ashokan Farewell", "Jay Ungar") is None


def test_unknown_composer_blocks_opus_only_key():
    assert works.work_ref("Etudes Op. 60", "") is None


def test_number_in_title_is_picked_up():
    ref = works.work_ref("24 Caprices for Solo Violin Op. 1: No. 12", "Niccolò Paganini")
    assert ref and ref.number == 12
    assert "no." not in ref.set_title.lower()


# --- movement index recovery -------------------------------------------------


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Op. 28 No. 12", 12),           # Chopin, from a font-size 14 subtitle
        ("Etude No.9 Op.60", 9),         # Carcassi
        ("Etude 7, Op 176", 7),          # Duvernoy — form+number, no "No."
        ("05. Bird In Flight", 5),       # Bartók, leading index
        ("38-Winter Solstice Song", 38),
        ("Prelude in C Minor, Op. 28, No. 20", 20),
        ("24 Caprices for Solo Violin Op. 1", None),  # a collection title, not an index
        ("6 Concert Etudes", None),
        ("Prelude", None),
        ("", None),
        (None, None),
    ],
)
def test_index_in(text, expected):
    assert works.index_in(text) == expected


def test_opus_is_never_read_as_the_index():
    assert works.index_in("Etude Op. 60") is None
    assert works.index_in("Op. 28 No. 4") == 4


def _score(credits: list[tuple[float, str]], **header: str) -> str:
    head = "".join(f"<{k.replace('_','-')}>{v}</{k.replace('_','-')}>"
                   for k, v in header.items())
    body = "".join(
        f'<credit-words default-x="1" default-y="{1000 - i}" font-size="{size}">'
        f"{text}</credit-words>"
        for i, (size, text) in enumerate(credits)
    )
    return f"<score-partwise><work>{head}</work><credit>{body}</credit></score-partwise>"


def test_credits_are_ordered_by_prominence():
    xml = _score([(12, "Frédéric Chopin"), (24, "Prelude"), (14, "Op. 28 No. 12")])
    assert works.credit_texts(xml)[:3] == ["Prelude", "Op. 28 No. 12", "Frédéric Chopin"]


def test_movement_index_prefers_credits_over_a_stale_header():
    """One Bartók set repeats <work-title>Quasi adagio across three different
    pieces; the engraved credit is the one that actually varies."""
    xml = _score([(24, "38-Winter Solstice Song"), (12, "Béla Bartók")],
                 work_title="Quasi adagio")
    assert works.movement_index(xml) == 38


def test_explicit_movement_number_wins():
    xml = _score([(24, "Prelude"), (14, "Op. 28 No. 12")], movement_number="7")
    assert works.movement_index(xml) == 7


def test_movement_index_falls_back_to_the_catalog_title():
    xml = _score([(24, "Prelude")])
    assert works.movement_index(xml, title="Preludes Op. 28: No. 4") == 4


def test_movement_index_absent_is_none():
    assert works.movement_index(_score([(24, "Canon in D")])) is None


# --- clustering --------------------------------------------------------------


def _rows(*specs: tuple[str, str, str]) -> list[dict]:
    return [{"uid": u, "title": t, "composer": c} for u, t, c in specs]


def test_singletons_are_not_clusters():
    rows = _rows(("a", "24 Caprices for Solo Violin Op. 1", "Niccolò Paganini"))
    assert works.build_clusters(rows) == {}


def test_cluster_gathers_the_scattered_rows():
    rows = _rows(*[(f"u{i}", "24 Caprices for Solo Violin Op. 1", "Niccolò Paganini")
                   for i in range(10)])
    clusters = works.build_clusters(rows)
    assert len(clusters) == 1
    assert len(next(iter(clusters.values())).members) == 10


def test_not_groupable_without_two_distinct_numbers():
    """Twelve uploads of BWV 1068 all resolve to movement 3 — they are twelve
    copies of "Air on the G String", not a suite. Leave them alone."""
    c = works.Cluster(key="cat:bwv1068", set_title="Orchestral Suite BWV 1068")
    c.members = [works.Member(uid=f"u{i}", title="t", number=3) for i in range(12)]
    assert not c.groupable()
    assert c.assignments() == {}


def test_not_groupable_when_nothing_resolved():
    c = works.Cluster(key="cat:p37", set_title="Canon and Gigue P.37")
    c.members = [works.Member(uid=f"u{i}", title="t") for i in range(25)]
    assert not c.groupable()


def test_duplicate_index_keeps_only_the_first():
    """Three Chopin rows resolve to No. 20 — one is an arrangement for band that
    wandered into the piano set. A card cannot show two No. 20s meaningfully."""
    c = works.Cluster(key="frederic chopin|op28", set_title="Preludes Op. 28")
    c.members = [
        works.Member(uid="a", title="Preludes Op. 28", number=4),
        works.Member(uid="b", title="Preludes Op. 28", number=20),
        works.Member(uid="c", title="Preludes Op. 28", number=20),
    ]
    assigned = c.assignments()
    assert sorted(n for n, _ in assigned.values()) == [4, 20]
    assert len(assigned) == 2


def test_assignments_rewrite_titles_so_the_client_can_label_them():
    """``groupMovements.ts`` labels a movement by stripping the work's shared title
    prefix from the row title — identical titles would render as "Movement ?"."""
    c = works.Cluster(key="niccolo paganini|op1", set_title="24 Caprices for Solo Violin Op. 1")
    c.members = [
        works.Member(uid="a", title="24 Caprices for Solo Violin Op. 1", number=3),
        works.Member(uid="b", title="24 Caprices for Solo Violin Op. 1", number=12),
    ]
    titles = {uid: title for uid, (_, title) in c.assignments().items()}
    assert titles["a"] == "24 Caprices for Solo Violin Op. 1: No. 3"
    assert titles["b"] == "24 Caprices for Solo Violin Op. 1: No. 12"
    assert titles["a"] != titles["b"]


# --- movement names (sets that number nothing) -------------------------------


def test_movement_name_skips_the_set_title_and_the_composer():
    xml = _score([(24, "Requiem in D minor"), (18, "Lacrimosa"), (12, "W. A. Mozart")])
    assert works.movement_name(
        xml, set_title="Requiem in D minor K. 626", composer="Wolfgang Amadeus Mozart"
    ) == "Lacrimosa"


def test_movement_name_rejects_an_arrangers_byline():
    """Engravers sign their credits; "Bach arr. for solo guitar Dempsey 26/7/11"
    is a byline, not a movement."""
    xml = _score([(24, "Bach arr. for solo guitar Dempsey 26/7/11"), (18, "Toccata in D")])
    assert works.movement_name(xml, set_title="Toccata and Fugue BWV 565") == "Toccata in D"


def test_movement_name_rejects_scraps():
    assert works.movement_name(_score([(24, "a XV")]), set_title="Don Giovanni") is None
    assert works.movement_name(_score([(24, "Requiem")]), set_title="Requiem") is None


def test_named_grouping_needs_two_distinct_names():
    c = works.Cluster(key="cat:k626", set_title="Requiem in D minor K. 626")
    c.members = [
        works.Member(uid="a", title="Requiem in D minor K. 626", name="Lacrimosa"),
        works.Member(uid="b", title="Requiem in D minor K. 626", name="Kyrie"),
    ]
    assert c.named_groupable()
    titles = {u: t for u, (_, t) in c.named_assignments().items()}
    assert titles["a"] == "Requiem in D minor K. 626: Lacrimosa"
    assert titles["b"] == "Requiem in D minor K. 626: Kyrie"


def test_named_grouping_keeps_movement_number_null():
    """Inventing a performance order would be a guess; NULL sorts stably."""
    c = works.Cluster(key="cat:k626", set_title="Requiem K. 626")
    c.members = [
        works.Member(uid="a", title="t", name="Kyrie"),
        works.Member(uid="b", title="t", name="Dies irae"),
    ]
    assert all(n is None for n, _ in c.named_assignments().values())


def test_numbered_sets_never_fall_back_to_names():
    c = works.Cluster(key="niccolo paganini|op1", set_title="24 Caprices Op. 1")
    c.members = [
        works.Member(uid="a", title="t", number=3),
        works.Member(uid="b", title="t", number=12),
    ]
    assert c.groupable()
    assert not c.named_groupable()
    assert c.named_assignments() == {}


def test_one_repeated_name_is_not_a_work():
    """Twenty-five uploads all calling themselves "Canon in D" are one piece."""
    c = works.Cluster(key="cat:p37", set_title="Canon and Gigue P.37")
    c.members = [works.Member(uid=f"u{i}", title="t", name="Canon in D") for i in range(25)]
    assert not c.named_groupable()


def test_work_uid_is_stable_and_namespaced():
    a = works.work_uid_for("niccolo paganini|op1")
    assert a == works.work_uid_for("niccolo paganini|op1")
    assert a != works.work_uid_for("frederic chopin|op28")
    # Must not collide with the intra-file splitter, whose work_uid is a file uid.
    assert a.startswith("work:")
