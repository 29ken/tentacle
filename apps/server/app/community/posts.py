from __future__ import annotations

import os
import re

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)
from . import notifications, push_i18n

router = APIRouter()


# --- Feature gate: feed deferred ---------------------------------------------------
#
# The feed (posts, likes, comments) is DEFERRED, not deleted. It is the app's only
# open user-generated-content surface, which makes it the bulk of the moderation and
# child-safety burden — and a feed with no critical mass is worse than no feed. The
# social graph itself (accounts, follows, studios, classrooms) stays on; only the
# content stream on top of it ships OFF. Flip TENTACLE_FEED_ENABLED=1 to turn it on
#
# BEFORE FLIPPING IT ON (audit b1#10, parked until this ships): no client call sends an
# Idempotency-Key, so a retried POST of a post, comment or like lands twice. The server
# side already exists (app/idempotency.py); the gap is the client's write paths in
# api/community.ts. Today nothing duplicates because this is off and a repeated
# homework turn-in is a legitimate extra take. The week the feed turns on is the week
# that stops being true.
# for everyone; TENTACLE_FEED_ALLOWLIST is a comma/space-separated list of account
# ids that keep access while it is deferred (internal/demo accounts), so we can keep
# dogfooding without exposing the surface to the general user base. Deleting posts
# and comments stays open regardless — users can always remove their own content.
# GET /feed/enabled hands the same verdict to the client so it knows whether to show
# the Feed tab at all.
FEED_ENABLED = os.environ.get("TENTACLE_FEED_ENABLED", "").strip().lower() in {
    "1", "true", "yes", "on",
}
_FEED_ALLOWLIST = frozenset(
    tok for tok in re.split(r"[,\s]+", os.environ.get("TENTACLE_FEED_ALLOWLIST", "")) if tok
)


def _feed_allowed(user_id: int | None) -> bool:
    """Whether this viewer may use the feed while it is deferred: when enabled
    globally, or for an allowlisted (internal/demo) account. Anonymous viewers get
    the global verdict only."""
    return FEED_ENABLED or (user_id is not None and str(user_id) in _FEED_ALLOWLIST)


def _require_feed(user_id: int | None) -> None:
    if not _feed_allowed(user_id):
        # 503 (not 403) reads as "temporarily unavailable" and reuses the client's
        # existing unavailable handling; the client also hides the UI (GET /enabled).
        raise HTTPException(status_code=503, detail="the community feed is currently unavailable")


@router.get("/feed/enabled")
def feed_enabled(viewer_row: sqlite3.Row | None = Depends(viewer)) -> dict:
    """Whether the current viewer may see the feed UI. Deferred: the client shows the
    Feed tab (and post/share surfaces) only when this returns true, so the same
    shipped app reveals the feed to allowlisted accounts and hides it from everyone
    else. Every feed endpoint enforces the same check, so this governs visibility
    only."""
    return {"enabled": _feed_allowed(viewer_row["id"] if viewer_row is not None else None)}


# --- Posts, feed, likes, comments ------------------------------------------------

@router.post("/posts")
def create_post(
    post: NewPost,
    request: Request,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_feed(user["id"])
    if not post.caption.strip() and not post.piece_title:
        raise HTTPException(status_code=400, detail="say something, or attach a practice run")
    content_filter.assert_clean(post.caption, field="post")
    # The piece title is the player's own text too — it is on the feed card, in
    # the like/comment notification a stranger receives, and in the moderation
    # queue — and it went in unfiltered next to a caption that was.
    content_filter.assert_clean(post.piece_title or "", field="piece")
    _require_verified_email(user)
    idem = request.headers.get("idempotency-key")
    # Progress only means something next to the take it improves on, so a caption-only
    # post can't carry one — and store the VALIDATED model, never the raw request body,
    # so only PostProgress' bounded numeric fields reach the column.
    progress = (
        json.dumps(post.progress.model_dump(exclude_none=True))
        if post.progress is not None and post.piece_title
        else None
    )
    try:
        cur = conn.execute(
            "INSERT INTO posts (user_id, caption, piece_title, score, kind, greens, yellows, reds, "
            "bpm, progress, created_at, idempotency_key) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            (
                user["id"],
                post.caption.strip(),
                post.piece_title,
                post.score,
                post.kind,
                post.greens,
                post.yellows,
                post.reds,
                post.bpm,
                progress,
                cdb.utcnow_iso(),
                idem,
            ),
        )
        new_id = cur.fetchone()["id"]
    except db_pg.IntegrityError:
        # Double-submit with the same Idempotency-Key: return the post the first
        # request already created instead of a second row. Only a key can explain
        # the collision, though — with none sent, an integrity failure is something
        # else (the account deleted under the request, say) and the lookup below
        # would find no row and dereference None into a 500.
        conn.rollback()
        prior = (
            conn.execute(
                "SELECT id FROM posts WHERE user_id = ? AND idempotency_key = ?",
                (user["id"], idem),
            ).fetchone()
            if idem
            else None
        )
        if prior is None:
            raise HTTPException(status_code=409, detail="that post couldn't be saved — try again")
        new_id = prior["id"]
    row = conn.execute(f"{_POST_SELECT} WHERE p.id = ?", (new_id,)).fetchone()
    return _post_payload(conn, row, user["id"])


@router.get("/feed")
def feed(
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    per_page: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Your timeline: your own posts + everyone you follow, newest first."""
    _require_feed(user["id"])
    per, offset = _page(page, per_page)
    frag, fp = _block_exclude("p.user_id", user["id"])
    rows = conn.execute(
        f"{_POST_SELECT} WHERE (p.user_id = ? OR p.user_id IN "
        "(SELECT followee_id FROM follows WHERE follower_id = ?))" + frag
        + " ORDER BY p.id DESC LIMIT ? OFFSET ?",
        (user["id"], user["id"], *fp, per, offset),
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, user["id"]), "page": page}


@router.get("/posts/recent")
def recent_posts(
    limit: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Everyone's newest posts — the signed-out / discover view.

    NOTE (2026-09-07 audit): this, /users/{u}/posts and the comment list are the
    three social reads still open to anonymous callers, while profiles, search, the
    boards, live studios and repertoire were all deliberately closed in 5d6835fd
    ("a browsable roll of strangers in an app used by children"). Turning the feed
    on therefore republishes children's posts, handles and avatars to the open web.
    That is currently INTENTIONAL — test_enabled_globally_includes_anonymous pins
    it — so whether the feed flag means "the open web" or "signed-in only" is an
    owner decision, not a bug to fix here."""
    viewer_id = viewer_row["id"] if viewer_row is not None else None
    _require_feed(viewer_id)
    frag, fp = _block_exclude("p.user_id", viewer_id)
    where = " WHERE 1=1" + frag if frag else ""
    rows = conn.execute(
        f"{_POST_SELECT}{where} ORDER BY p.id DESC LIMIT ?", (*fp, limit)
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, viewer_id)}


@router.get("/users/{username}/posts")
def user_posts(
    username: str,
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    per_page: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    # Anonymous-readable while the feed is on — see recent_posts above.
    viewer_id = viewer_row["id"] if viewer_row is not None else None
    _require_feed(viewer_id)
    # Same visibility rule as the profile: a child awaiting consent has no public
    # post list, and a blocker's is an ordinary absence to the person they blocked.
    target = _visible_user_or_404(conn, username, viewer_row)
    per, offset = _page(page, per_page)
    frag, fp = _block_exclude("p.user_id", viewer_id)
    rows = conn.execute(
        f"{_POST_SELECT} WHERE p.user_id = ?" + frag + " ORDER BY p.id DESC LIMIT ? OFFSET ?",
        (target["id"], *fp, per, offset),
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, viewer_id), "page": page}


@router.delete("/posts/{post_id}")
def delete_post(
    post_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    row = _post_or_404(conn, post_id)
    if row["user_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="you can only delete your own posts")
    conn.execute("DELETE FROM posts WHERE id = ?", (post_id,))
    return {"ok": True}


@router.put("/posts/{post_id}/like")
def like_post(
    post_id: int,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_feed(user["id"])
    post = _post_or_404(conn, post_id)  # 404 before we touch anything
    # Same as add_comment: a block is symmetric, so a blocked user cannot reach the
    # blocker's post to like it either (notify() would drop the notification, but
    # the row would still be there and counted).
    if _is_blocked(conn, user["id"], post["user_id"]):
        raise HTTPException(status_code=404, detail="no such post")
    cur = conn.execute(
        "INSERT INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING RETURNING post_id",
        (post_id, user["id"], cdb.utcnow_iso()),
    )
    # Only a like that actually landed is news (a repeat tap is a no-op).
    if cur.fetchone() is not None:
        who = user["display_name"] or user["username"]
        notifications.notify(
            conn,
            post["user_id"],
            "like",
            actor_id=user["id"],
            ref=f"post:{post_id}",
            meta={"piece": post["piece_title"] or ""},
            alert=push_i18n.Message("like", {"who": who}),
        )
    # Re-read AFTER the write: the counts now ride along on the row (_POST_SELECT), so a
    # row fetched before the insert would report the pre-like count.
    return _post_payload(conn, _post_or_404(conn, post_id), user["id"])


@router.delete("/posts/{post_id}/like")
def unlike_post(
    post_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_feed(user["id"])
    _post_or_404(conn, post_id)
    conn.execute("DELETE FROM likes WHERE post_id = ? AND user_id = ?", (post_id, user["id"]))
    return _post_payload(conn, _post_or_404(conn, post_id), user["id"])


@router.get("/posts/{post_id}/comments")
def list_comments(
    post_id: int,
    limit: int = Query(default=MAX_PER_PAGE, ge=1, le=MAX_PER_PAGE),
    before_id: int | None = Query(default=None, ge=1),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """One page of a post's comments, in reading order, keyset-paged.

    This was the one collection read in this module with NO bound at all — every sibling (the feed, a user's posts, the
    follow lists, the notification inbox) pages, and this one selected every row a
    post had ever collected and built a payload from all of them.

    Selected newest-first so a long thread truncates to its most RECENT comments,
    then reversed so the page still reads oldest-to-newest as a thread should.
    `before_id` (the smallest id on the page you have) walks further back.
    """
    viewer_id = viewer_row["id"] if viewer_row is not None else None
    _require_feed(viewer_id)
    post = _post_or_404(conn, post_id)
    # The same block check like_post and add_comment apply: a blocked viewer who
    # kept a post id from before the block could still read every third-party reply
    # on the blocker's post here, which is watching the blocker's activity — the one
    # thing a block promises to stop. 404, not 403, so the block is not announced.
    if viewer_id is not None and _is_blocked(conn, viewer_id, post["user_id"]):
        raise HTTPException(status_code=404, detail="post not found")
    # Blocked authors are excluded in SQL, not after the fact, so `limit` means what
    # it says: filtering the fetched page in Python could hand back a short or empty
    # page while older comments still existed, and the client had no way to tell.
    frag, fp = _block_exclude("c.user_id", viewer_id)
    sql = (
        "SELECT c.*, u.username, u.display_name, u.instrument, u.avatar FROM comments c "
        "JOIN users u ON u.id = c.user_id WHERE c.post_id = ?" + frag
    )
    params: list = [post_id, *fp]
    if before_id is not None:
        sql += " AND c.id < ?"
        params.append(before_id)
    sql += " ORDER BY c.id DESC LIMIT ?"
    params.append(limit)
    rows = list(reversed(conn.execute(sql, tuple(params)).fetchall()))
    return {
        "comments": [
            {
                "id": r["id"],
                "author": _mini_user(r),
                "text": r["text"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]
    }


@router.post("/posts/{post_id}/comments")
def add_comment(
    post_id: int,
    comment: NewComment,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_feed(user["id"])
    post = _post_or_404(conn, post_id)
    # A block has to hold on the WRITE path too. It was applied only to reads: the
    # post lists filter a blocked author out and the comment list hides their rows,
    # so a blocked user could still comment on the blocker's post and the blocker
    # was the one person who could not see it — or delete it — while everyone else
    # could. 404, not 403: the blocker's post is not theirs to know about.
    if _is_blocked(conn, user["id"], post["user_id"]):
        raise HTTPException(status_code=404, detail="no such post")
    content_filter.assert_clean(comment.text, field="comment")
    _require_verified_email(user)
    comment_id = conn.execute(
        "INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?, ?, ?, ?) RETURNING id",
        (post_id, user["id"], comment.text.strip(), cdb.utcnow_iso()),
    ).fetchone()["id"]
    who = user["display_name"] or user["username"]
    notifications.notify(
        conn,
        post["user_id"],
        "comment",
        actor_id=user["id"],
        ref=f"post:{post_id}",
        # The words themselves, trimmed — a comment notification that doesn't show
        # the comment is a wasted trip back into the app.
        meta={"piece": post["piece_title"] or "", "text": comment.text.strip()[:140]},
        alert=push_i18n.Message("comment", {"who": who, "text": comment.text.strip()[:140]}),
    )
    return {
        "id": comment_id,
        "author": _mini_user(user),
        "text": comment.text.strip(),
        "created_at": cdb.utcnow_iso(),
    }


@router.delete("/comments/{comment_id}")
def delete_comment(
    comment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    row = conn.execute(
        "SELECT c.user_id AS commenter, p.user_id AS poster FROM comments c "
        "JOIN posts p ON p.id = c.post_id WHERE c.id = ?",
        (comment_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="comment not found")
    # The commenter can delete their words; the post's owner can moderate their post.
    if user["id"] not in (row["commenter"], row["poster"]):
        raise HTTPException(status_code=403, detail="you can only delete your own comments")
    conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
    return {"ok": True}
