"""Library providers. Importing this package registers the built-in providers."""

from . import folder  # noqa: F401 - registers FolderProvider presets (musetrainer, openscore, …)
from . import imslp  # noqa: F401 - registers ImslpProvider (live)
from . import pdmx  # noqa: F401 - registers PdmxProvider in the REGISTRY
from . import thesession  # noqa: F401 - registers TheSessionProvider
from . import user  # noqa: F401 - registers UserProvider (source="user", uploaded scores)
from .base import REGISTRY, LibraryProvider, get_provider, register

__all__ = ["REGISTRY", "LibraryProvider", "get_provider", "register"]
