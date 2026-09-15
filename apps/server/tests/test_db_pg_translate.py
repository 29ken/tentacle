"""db_pg._translate — the sqlite-to-psycopg placeholder rewrite.

No Postgres needed: the function is pure. It exists because the stores are written
with sqlite's `?` placeholders and psycopg wants `%s`, and because psycopg reads a bare
`%` in statement text as the start of a placeholder. A literal `%` therefore has to
be doubled BEFORE the `?` → `%s` swap introduces percents of its own.

Why this is pinned: the comment on the function used to say the codebase keeps no
literal `%` in SQL text, which invited dropping the doubling as dead code. It was
never true — the student store's diagnostic-probe read is a LIKE with an inline
pattern — and the query works only because of the doubling. Remove it and every
`/student/*` diagnostic-completion read raises "not all arguments converted".
"""

import re
from pathlib import Path

from app import db_pg


def test_a_like_literal_survives_the_placeholder_rewrite():
    sql = "SELECT id FROM t WHERE payload LIKE '%\"probe\"%' AND user_id = ? LIMIT ?"
    out = db_pg._translate(sql)
    assert out == "SELECT id FROM t WHERE payload LIKE '%%\"probe\"%%' AND user_id = %s LIMIT %s"
    # What psycopg will render the text back to, with the params substituted.
    assert out.replace("%%", "%").count("%s") == 2


def test_the_invariant_the_doubling_defends_is_live_in_the_tree():
    """A literal % in SQL text run through db_pg is not hypothetical; the student store
    carries one. If this ever stops matching, the comment on _translate may be relaxed —
    not before."""
    store = (Path(__file__).resolve().parents[1] / "app" / "student" / "store.py").read_text()
    assert re.search(r"LIKE '%[^']*%'", store), "student/store.py no longer has an inline LIKE"
