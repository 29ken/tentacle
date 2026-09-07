"""The social reads are signed-in only, and never list an account that hasn't
cleared the age gate.

Player search used to be a directory (an empty query listed the newest
members), and the global practice board, profiles and follower lists were
readable by anyone on the open web — names, handles, faces and weekly minutes
of every player, children included. These tests hold the new line: sign in to
read any of it, nobody browses, and a school-consented under-13 — admitted to
classwork by their teacher, to nothing social — is neither findable nor ranked
outside their class.
"""
from __future__ import annotations

from test_class_students import ADULT, _class, _join_and_approve, _today
from test_community import client, register  # noqa: F401 - fixtures

CHILD = _today().year - 11  # an honest 11-year-old: consent_status 'pending'


def test_search_needs_sign_in_and_never_browses(client):
    auth, _ = register(client, "anna.violin", display_name="Anna K")
    register(client, "ben")
    assert client.get("/community/users", params={"q": "anna"}).status_code == 401
    found = client.get("/community/users", params={"q": "@anna"}, headers=auth).json()["users"]
    assert [u["username"] for u in found] == ["anna.violin"]
    # An empty query is not a directory — even signed in, even with members to list.
    assert client.get("/community/users", headers=auth).json()["users"] == []
    assert client.get("/community/users", params={"q": "  @ "}, headers=auth).json()["users"] == []


def test_a_wildcard_query_is_not_a_directory(client):
    """`q=%` reached the LIKE pattern as a wildcard rather than a term, so it
    matched every age-gated account and handed back exactly the browsable roll of
    members — teenagers included — the endpoint exists to not be."""
    auth, _ = register(client, "anna.violin", display_name="Anna K")
    register(client, "ben")
    for q in ("%", "_", "%a%", "%_%"):
        assert client.get("/community/users", params={"q": q}, headers=auth).json()["users"] == []
    # A handle really containing the character is still findable by it.
    found = client.get("/community/users", params={"q": "anna."}, headers=auth).json()["users"]
    assert [u["username"] for u in found] == ["anna.violin"]


def test_profiles_and_follow_lists_need_sign_in(client):
    auth, _ = register(client, "anna")
    for path in (
        "/community/users/anna",
        # The pieces a named player is working on — a child's practice list, and
        # a username oracle besides (404 for a handle nobody has).
        "/community/users/anna/repertoire",
        "/community/users/anna/followers",
        "/community/users/anna/following",
        "/community/leaderboard",
        "/community/leaderboard?scope=friends",
        # Who is at their instrument right now — names and faces, children's too.
        "/community/studios/live",
    ):
        assert client.get(path).status_code == 401, path
        assert client.get(path, headers=auth).status_code == 200, path


def test_the_owner_sees_their_own_consent_status(client):
    auth, me = register(client, "anna")
    assert me["consent_status"] == "granted"
    other, _ = register(client, "ben")
    # …and nobody else's: it's private, like is_adult and the email.
    assert "consent_status" not in client.get("/community/users/anna", headers=other).json()


def test_a_school_consented_child_is_neither_findable_nor_ranked(client):
    teacher = register(client, "director", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    kid_auth, kid = register(client, "kid", display_name="Kid Fiddler", birth_year=CHILD)
    assert kid["consent_status"] == "pending"
    _join_and_approve(client, teacher, cls, kid_auth, "kid")
    # School consent admits the child to classwork: practice minutes are recorded…
    r = client.put(
        "/community/me/practice-minutes",
        json={"minutes": {_today().isoformat(): 30}},
        headers=kid_auth,
    )
    assert r.status_code == 200, r.text
    # …but the child is not on the public board, under either scope…
    for scope in ("global", "friends"):
        board = client.get(f"/community/leaderboard?scope={scope}", headers=teacher).json()
        assert "kid" not in [e["username"] for e in board["entries"]], scope
    # …not even on their own view of it…
    mine = client.get("/community/leaderboard", headers=kid_auth).json()["entries"]
    assert "kid" not in [e["username"] for e in mine]
    # …and no search finds them, by handle or by name.
    for q in ("kid", "fiddler"):
        assert client.get("/community/users", params={"q": q}, headers=teacher).json()["users"] == []


def test_a_pending_child_cannot_be_followed(client):
    """Following is louder than being listed: it writes a notification, pushes a
    stranger's name to the child's phone, and republishes them in the follower's
    public /following list. Search and the boards already exclude a 'pending'
    under-13, so the follow edge must be refused too — and with the same 404 as an
    unknown handle, so this does not become an oracle for which children exist."""
    teacher = register(client, "director2", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    kid_auth, kid = register(client, "kid2", display_name="Kid Two", birth_year=CHILD)
    assert kid["consent_status"] == "pending"
    _join_and_approve(client, teacher, cls, kid_auth, "kid2")

    stranger = register(client, "stranger", birth_year=ADULT)[0]
    r = client.put("/community/users/kid2/follow", headers=stranger)
    assert r.status_code == 404, r.text
    # Indistinguishable from a handle that does not exist: the body is exactly what
    # an unknown handle of the SAME name returns, so nothing in the response reveals
    # that a child called kid2 is there at all. (The messages each echo the handle
    # asked for, which is why this compares against that shape rather than against
    # another handle's reply.)
    missing = client.put("/community/users/nobody-here/follow", headers=stranger)
    assert missing.status_code == 404
    assert r.json() == {"detail": "no user 'kid2'"}
    assert missing.json() == {"detail": "no user 'nobody-here'"}

    # And nothing was created: the child has no followers, the stranger follows nobody.
    assert client.get("/community/users/kid2/followers", headers=teacher).json()["users"] == []
    assert client.get("/community/users/stranger/following", headers=teacher).json()["users"] == []


def test_follow_lists_do_not_publish_a_pending_child(client):
    """Even where an edge already exists — created before this rule, or by a route
    that predates it — the lists must not hand the child's profile back. They are
    walkable breadth-first from any handle, which makes them a directory otherwise."""
    teacher = register(client, "director3", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    kid_auth, _ = register(client, "kid3", display_name="Kid Three", birth_year=CHILD)
    _join_and_approve(client, teacher, cls, kid_auth, "kid3")
    adult = register(client, "grownup", birth_year=ADULT)[0]

    # The child follows an adult — that direction is not gated, so the edge exists.
    assert client.put("/community/users/grownup/follow", headers=kid_auth).status_code in (200, 403)

    listed = client.get("/community/users/grownup/followers", headers=teacher).json()["users"]
    assert "kid3" not in [u["username"] for u in listed]


def test_an_adult_is_ranked_as_before(client):
    auth, _ = register(client, "anna", birth_year=ADULT)
    client.put(
        "/community/me/practice-minutes",
        json={"minutes": {_today().isoformat(): 12}},
        headers=auth,
    )
    entries = client.get("/community/leaderboard", headers=auth).json()["entries"]
    assert [(e["username"], e["is_me"]) for e in entries] == [("anna", True)]


def test_a_pending_child_cannot_register_a_push_token(client):
    """A device token is a persistent identifier, which COPPA treats as personal
    information in its own right — and the client registers one on launch whenever
    a session token exists, so it took no deliberate act by the child. The route
    used `current_user`, which only authenticates, while the module's own contract
    says to use the consent gate on *every* endpoint that persists data
    attributable to the user."""
    kid_auth, kid = register(client, "kid_push", birth_year=CHILD)
    assert kid["consent_status"] == "pending"

    token = "a" * 64
    r = client.post("/community/push/register", json={"token": token}, headers=kid_auth)
    assert r.status_code == 403
    assert r.headers.get("X-Consent-Required") == "parental_consent_required"

    # An adult on the same device registers exactly as before.
    adult_auth, _ = register(client, "grown_push", birth_year=ADULT)
    assert client.post(
        "/community/push/register", json={"token": token}, headers=adult_auth
    ).status_code == 200
