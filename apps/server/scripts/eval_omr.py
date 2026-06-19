"""Run the OMR accuracy loop — render a labeled corpus, transcribe it, score it.

Thin wrapper around ``app.omr.eval.benchmark`` (so it runs like the other eval
scripts in this folder). It also points ``SSL_CERT_FILE`` at certifi so oemer's
first-run model download doesn't fail behind a strict TLS setup.

Usage (from apps/server):
    python scripts/eval_omr.py --engine vision --per-category 5 --out _results/omr
    python scripts/eval_omr.py --engine oemer --degrade scan
    python scripts/eval_omr.py --engine ensemble --categories double_stops,fast
    python scripts/eval_omr.py --engine vision --instruments cello,bass   # bass-clef only
    python scripts/eval_omr.py --corpus-dir testdata/omr/real    # real scans + truth

The corpus spans the string family (violin/viola/cello/double bass); `--instruments`
selects a subset and the report breaks accuracy down per instrument.

``vision`` (Claude reads the page) needs ANTHROPIC_API_KEY and is the high-accuracy
path; ``oemer`` runs locally with no key. Re-run after an engine change and diff
the two report.json files to see whether the number actually moved.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# oemer downloads its CNN checkpoints on first run; make TLS verification work out
# of the box (Python builds without a system CA bundle otherwise fail the fetch).
if not os.environ.get("SSL_CERT_FILE"):
    try:
        import certifi

        os.environ["SSL_CERT_FILE"] = certifi.where()
        os.environ.setdefault("REQUESTS_CA_BUNDLE", certifi.where())
    except Exception:  # noqa: BLE001 - best effort; vision/oemer-less runs don't need it
        pass

from app.omr.eval.benchmark import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
