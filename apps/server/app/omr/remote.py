"""Remote OMR engine — call a commercial OMR API (the "use a better model" path).

Posts the (preprocessed) page to a documented third-party OMR API and returns its
MusicXML. Defaults to Sheet Music Manager's contract
(``POST https://api.sheetmusicmanager.com/v1/upload``, ``Authorization: Bearer``,
multipart ``file`` + ``format``), but the endpoint/key are env-configurable so it
can point at any similar service (Halbestunde, etc.).

Plugs into the pipeline as an ordinary ``OmrEngine`` (like oemer/vision/Audiveris),
so it can be the primary engine in the ensemble or selected on its own. Self-
disables when no API key is set, so the ensemble falls back cleanly.

Response handling is deliberately forgiving because exact shapes vary by service:
  * body is MusicXML            -> use it
  * JSON ``{"musicxml": "..."}``-> use it
  * JSON with a result URL      -> fetch it (with auth)
Anything else raises with the response keys so the adapter is a one-line tweak.

Config (env):
  TENTACLE_OMR_REMOTE_URL     upload endpoint (default Sheet Music Manager)
  TENTACLE_OMR_REMOTE_KEY     API key (Bearer); also reads SHEETMUSICMANAGER_API_KEY
  TENTACLE_OMR_REMOTE_FORMAT  multipart "format" value (default "musicxml")
"""

from __future__ import annotations

import json
import logging
import os
import ssl
import urllib.request
import uuid
from pathlib import Path

from .engines import EngineUnavailableError, OmrEngineError, OmrResult, ProgressCallback

log = logging.getLogger("tentacle.omr")

_DEFAULT_URL = "https://api.sheetmusicmanager.com/v1/upload"
_RESULT_URL_KEYS = ("musicxml_url", "result_url", "download_url", "url")


def _ssl_context() -> ssl.SSLContext | None:
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return None


def _looks_like_musicxml(text: str) -> bool:
    head = text.lstrip()[:512]
    return head.startswith("<?xml") or "score-partwise" in head or "score-timewise" in head


def _upload(
    endpoint: str, image_path: Path, api_key: str, fmt: str, timeout: float
) -> tuple[int, str, bytes]:
    """multipart/form-data POST of the file + format; returns (status, content_type, body)."""
    boundary = "----tentacle" + uuid.uuid4().hex
    crlf = b"\r\n"
    parts: list[bytes] = []
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="format"\r\n\r\n{fmt}'.encode())
    parts.append(
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
            f'filename="{image_path.name}"\r\nContent-Type: application/octet-stream\r\n\r\n'
        ).encode()
        + image_path.read_bytes()
    )
    body = crlf.join(parts) + f"\r\n--{boundary}--\r\n".encode()

    req = urllib.request.Request(endpoint, data=body, method="POST")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    req.add_header("Authorization", f"Bearer {api_key}")
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:  # noqa: S310
        return resp.status, resp.headers.get_content_type(), resp.read()


def _get(url: str, api_key: str, timeout: float) -> bytes:
    req = urllib.request.Request(url)
    if api_key:
        req.add_header("Authorization", f"Bearer {api_key}")
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:  # noqa: S310
        return resp.read()


class RemoteOmrEngine:
    name = "remote"

    def __init__(self, endpoint: str | None = None, api_key: str | None = None, timeout: float = 180.0) -> None:
        self._endpoint = endpoint or os.environ.get("TENTACLE_OMR_REMOTE_URL", _DEFAULT_URL)
        self._api_key = api_key or os.environ.get("TENTACLE_OMR_REMOTE_KEY") or os.environ.get(
            "SHEETMUSICMANAGER_API_KEY", ""
        )
        self._fmt = os.environ.get("TENTACLE_OMR_REMOTE_FORMAT", "musicxml")
        self._timeout = timeout

    def available(self) -> bool:
        return bool(self._api_key)

    def run(self, image_path, on_progress: ProgressCallback | None = None) -> OmrResult:
        if not self.available():
            raise EngineUnavailableError(
                "remote OMR needs an API key (TENTACLE_OMR_REMOTE_KEY / SHEETMUSICMANAGER_API_KEY)"
            )
        path = Path(image_path)
        if not path.exists():
            raise OmrEngineError(f"image not found: {path}")

        if on_progress:
            on_progress("Uploading to OMR API", 0.3)
        try:
            status, ctype, body = _upload(self._endpoint, path, self._api_key, self._fmt, self._timeout)
        except Exception as exc:  # noqa: BLE001
            raise OmrEngineError(f"remote OMR request failed: {exc}") from exc
        if status >= 400:
            raise OmrEngineError(f"remote OMR HTTP {status}: {body[:300]!r}")

        if on_progress:
            on_progress("Parsing transcription", 0.85)
        text = body.decode("utf-8", errors="replace")

        # 1) body is MusicXML
        if "xml" in (ctype or "") or _looks_like_musicxml(text):
            return self._result(text)
        # 2) JSON with the MusicXML inline or behind a URL
        try:
            obj = json.loads(text)
        except json.JSONDecodeError as exc:
            raise OmrEngineError(f"remote OMR returned non-XML, non-JSON: {exc}") from exc
        if isinstance(obj, dict):
            if isinstance(obj.get("musicxml"), str) and _looks_like_musicxml(obj["musicxml"]):
                return self._result(obj["musicxml"])
            for key in _RESULT_URL_KEYS:
                if isinstance(obj.get(key), str):
                    fetched = _get(obj[key], self._api_key, self._timeout).decode("utf-8", "replace")
                    return self._result(fetched)
        raise OmrEngineError(
            f"remote OMR: could not find MusicXML in response (keys: "
            f"{list(obj) if isinstance(obj, dict) else type(obj).__name__}). Adjust remote.py parsing."
        )

    def _result(self, musicxml: str) -> OmrResult:
        if not _looks_like_musicxml(musicxml):
            raise OmrEngineError("remote OMR: response did not contain MusicXML")
        log.info("remote OMR: received MusicXML (%d bytes)", len(musicxml))
        return OmrResult(musicxml=musicxml, engine=self.name)
