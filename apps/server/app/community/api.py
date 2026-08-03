"""Community API - aggregator.

Endpoints live in the per-domain routers imported below (auth, profile, studios,
classroom, repertoire, social, posts); shared deps, schemas and helpers live in
._shared. Split mechanically from one module - same paths, same behavior. The
`from ._shared import *` re-exports current_user/viewer/etc. so existing importers
(`from ..community.api import current_user`) and tests keep working."""
from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403
from . import auth, profile, studios, classroom, repertoire, social, posts, notifications

router = APIRouter(prefix="/community", tags=["community"])

for _sub in (auth.router,
             profile.router,
             studios.router,
             classroom.router,
             repertoire.router,
             social.router,
             posts.router,
             notifications.router):
    router.include_router(_sub)
