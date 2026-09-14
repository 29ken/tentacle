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


def test_a_pending_child_has_no_profile_outside_their_class(client):
    """The follow route's byte-identical 404 was worth nothing while GET
    /users/{handle} one line above it answered 200 with the child's name, face, bio
    and lifetime minutes to any signed-in stranger — and so did unfollow, block,
    repertoire and both follow lists, each 200 for a hidden child and 404 for a
    missing handle. The people who legitimately open a child's profile from a class
    still can: the child, and an active member of one of their classes."""
    teacher = register(client, "director4", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    kid_auth, kid = register(client, "kid4", display_name="Kid Four", birth_year=CHILD)
    assert kid["consent_status"] == "pending"
    _join_and_approve(client, teacher, cls, kid_auth, "kid4")
    mate_auth, _ = register(client, "mate4", birth_year=ADULT)
    _join_and_approve(client, teacher, cls, mate_auth, "mate4")
    stranger = register(client, "stranger4", birth_year=ADULT)[0]

    reads = (
        "/community/users/kid4",
        "/community/users/kid4/repertoire",
        "/community/users/kid4/followers",
        "/community/users/kid4/following",
    )
    for path in reads:
        r = client.get(path, headers=stranger)
        assert r.status_code == 404, (path, r.text)
        # Exactly what an unknown handle of the same name says — nothing in the
        # response reveals that a child called kid4 is there.
        assert r.json() == {"detail": "no user 'kid4'"}, path
    for path in ("/community/users/kid4/follow", "/community/users/kid4/block"):
        for method in (client.put, client.delete):
            r = method(path, headers=stranger)
            assert r.status_code == 404, (method, path, r.text)
            assert r.json() == {"detail": "no user 'kid4'"}

    # The teacher, a classmate and the child themself all still see the profile.
    for who in (teacher, mate_auth, kid_auth):
        for path in reads:
            assert client.get(path, headers=who).status_code == 200, path
    assert client.get("/community/users/kid4", headers=teacher).json()["username"] == "kid4"
    # An adult in the same class is visible to the stranger as before.
    assert client.get("/community/users/mate4", headers=stranger).status_code == 200


def test_a_block_reaches_every_read_of_the_blocker(client, monkeypatch):
    """Instagram-style blocking promises the blocked party stops seeing the blocker.
    The post lists honoured it, but the profile, a search by handle, the global
    board and the reply thread under the blocker's own post did not — so the
    blocked could keep watching the blocker's minutes, bio and conversations."""
    from app.community import posts as posts_api

    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    anna, _ = register(client, "anna", display_name="Anna K", birth_year=ADULT)
    bruno, _ = register(client, "bruno", birth_year=ADULT)
    carla, _ = register(client, "carla", birth_year=ADULT)
    pid = client.post("/community/posts", json={"caption": "my take"}, headers=anna).json()["id"]
    assert client.post(
        f"/community/posts/{pid}/comments", json={"text": "bravo"}, headers=carla
    ).status_code == 200
    assert client.post(
        f"/community/posts/{pid}/comments", json={"text": "meh"}, headers=bruno
    ).status_code == 200
    client.put(
        "/community/me/practice-minutes",
        json={"minutes": {_today().isoformat(): 40}},
        headers=anna,
    )
    # Before the block, Bruno sees all of it.
    assert client.get("/community/users/anna", headers=bruno).status_code == 200
    found = client.get("/community/users", params={"q": "@anna"}, headers=bruno).json()["users"]
    assert [u["username"] for u in found] == ["anna"]
    board = client.get("/community/leaderboard", headers=bruno).json()["entries"]
    assert "anna" in [e["username"] for e in board]

    assert client.put("/community/users/bruno/block", headers=anna).status_code == 200

    # Anna's profile, repertoire, posts and follow lists read as an absence to Bruno…
    for path in (
        "/community/users/anna",
        "/community/users/anna/repertoire",
        "/community/users/anna/followers",
        "/community/users/anna/following",
    ):
        r = client.get(path, headers=bruno)
        assert r.status_code == 404, (path, r.text)
        assert r.json() == {"detail": "no user 'anna'"}
    assert client.get("/community/users/anna/posts", headers=bruno).status_code == 404
    # …a search by her handle finds nobody, and the board no longer ranks her.
    assert client.get("/community/users", params={"q": "@anna"}, headers=bruno).json()["users"] == []
    board = client.get("/community/leaderboard", headers=bruno).json()["entries"]
    assert "anna" not in [e["username"] for e in board]
    # …and the thread under her post is gone with the post — a 404 like like/comment
    # give, not a 403 that would announce the block.
    assert client.get(f"/community/posts/{pid}/comments", headers=bruno).status_code == 404

    # Anna, the blocker, still sees Bruno (she needs to, to unblock him) but not his
    # line on her post — filtered in SQL, so the page stays full: with limit=1 the
    # one row handed back is Carla's, not an empty page with Bruno's row dropped.
    assert client.get("/community/users/bruno", headers=anna).status_code == 200
    page = client.get(
        f"/community/posts/{pid}/comments", params={"limit": 1}, headers=anna
    ).json()["comments"]
    assert [c["text"] for c in page] == ["bravo"]
    # Carla, a third party, still reads both.
    both = client.get(f"/community/posts/{pid}/comments", headers=carla).json()["comments"]
    assert [c["text"] for c in both] == ["bravo", "meh"]


def test_a_block_clears_the_studio_wall_both_ways(client):
    """The room shut its door to a blocked visitor, but the lines they had left on
    the wall stayed there for the owner to read, and the owner's lines stayed
    readable to them wherever the two still met."""
    anna, _ = register(client, "anna", birth_year=ADULT)
    ben, _ = register(client, "ben", birth_year=ADULT)
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=anna)
    assert client.post("/community/studios/anna/join", headers=ben).status_code == 200
    assert client.post(
        "/community/studios/anna/comments", json={"text": "hi from ben"}, headers=ben
    ).status_code == 200
    assert client.post(
        "/community/studios/anna/comments", json={"text": "hi from anna"}, headers=anna
    ).status_code == 200
    room = client.post("/community/studios/anna/heartbeat", headers=anna).json()
    assert [c["text"] for c in room["comments"]] == ["hi from ben", "hi from anna"]

    assert client.put("/community/users/ben/block", headers=anna).status_code == 200
    room = client.post("/community/studios/anna/heartbeat", headers=anna).json()
    assert [c["text"] for c in room["comments"]] == ["hi from anna"]


def test_the_studio_door_answers_a_hidden_owner_like_a_missing_one(client):
    """A room is reached by its owner's handle, so join, heartbeat and the wall
    were an existence oracle one router over from the profile: "no user" for a
    handle nobody has, "that studio isn't live right now" for a child awaiting
    consent, and "this studio is private" for the person the owner had blocked.
    Every one of those now reads exactly as an unknown handle does. Leave stays
    {ok: true} whatever the handle — a blocked visitor must still be able to get
    out of a room they were standing in, and an unknown room has nothing to leave."""
    teacher = register(client, "director5", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    kid_auth, kid = register(client, "kid5", birth_year=CHILD)
    assert kid["consent_status"] == "pending"
    _join_and_approve(client, teacher, cls, kid_auth, "kid5")
    stranger = register(client, "stranger5", birth_year=ADULT)[0]
    anna, _ = register(client, "anna", birth_year=ADULT)
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=anna)
    assert client.put("/community/users/stranger5/block", headers=anna).status_code == 200

    doors = (
        ("join", None),
        ("heartbeat", None),
        ("comments", {"text": "hello?"}),
    )
    for handle in ("kid5", "anna", "nobody-here"):
        for door, body in doors:
            r = client.post(f"/community/studios/{handle}/{door}", json=body, headers=stranger)
            assert r.status_code == 404, (handle, door, r.text)
            assert r.json() == {"detail": f"no user '{handle}'"}, (handle, door)
        r = client.post(f"/community/studios/{handle}/leave", headers=stranger)
        assert r.status_code == 200, (handle, r.text)
        assert r.json() == {"ok": True}

    # The room itself is fine: a third party still walks in.
    carla, _ = register(client, "carla", birth_year=ADULT)
    assert client.post("/community/studios/anna/join", headers=carla).status_code == 200


def test_the_live_list_never_names_an_owner_who_has_not_cleared_the_age_gate(client):
    """Opening a room already needs consent, so the list can only carry such a
    row when the owner's status changed under a live room — and then it named a
    child, at their instrument right now, to every signed-in stranger. Filtered on
    the same column search, the boards and the follow lists filter on."""
    from app.community import db as cdb

    anna, _ = register(client, "anna", birth_year=ADULT)
    ben, _ = register(client, "ben", birth_year=ADULT)
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=anna)
    live = client.get("/community/studios/live", headers=ben).json()["studios"]
    assert [s["owner"]["username"] for s in live] == ["anna"]

    conn = cdb.connect()  # the state no route can reach: consent withdrawn under a live room
    conn.execute("UPDATE users SET consent_status = 'pending' WHERE username = 'anna'")
    conn.commit()
    conn.close()
    assert client.get("/community/studios/live", headers=ben).json()["studios"] == []
