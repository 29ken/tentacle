"""Guards on the three files that decide what production actually runs: the Dockerfile,
the build-context filter beside it, and the two scripts that build and start the server.

None of these is exercised by any other test — the image is built on one Mac, by hand,
and a mistake in it surfaces as a running server that is subtly wrong (a key baked into
a layer, a library catalog that is silently empty, a dev server answering the whole
café). So, like `test_ci_workflow.py`, these read the shipped file and, where the logic
is shell, *execute the shell that ships* against stub binaries — a paraphrase of the
logic would keep passing after the real one regressed.
"""

from __future__ import annotations

import fnmatch
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path

SERVER = Path(__file__).resolve().parents[1]
DOCKERFILE = (SERVER / "Dockerfile").read_text()


# --- the build context -------------------------------------------------------------
# .dockerignore does NOT use .gitignore's rules. Docker matches each pattern against the
# whole context-relative path with Go's filepath.Match, where `*` never crosses a `/` and
# `**` is the only construct that does — so a bare `__pycache__` matches at the context
# ROOT only. That difference is the whole point of these tests, so the matcher below
# implements Docker's rules rather than reusing Python's pathspec-ish helpers.


def _patterns() -> list[str]:
    lines = (SERVER / ".dockerignore").read_text().splitlines()
    return [ln.strip() for ln in lines if ln.strip() and not ln.strip().startswith("#")]


def _match(pattern: str, path: str) -> bool:
    pats = pattern.strip("/").split("/")
    parts = path.split("/")

    def walk(i: int, j: int) -> bool:
        if i == len(pats):
            return j == len(parts)
        if pats[i] == "**":  # any number of path components, including none
            return any(walk(i + 1, k) for k in range(j, len(parts) + 1))
        if j < len(parts) and fnmatch.fnmatchcase(parts[j], pats[i]):
            return walk(i + 1, j + 1)
        return False

    return walk(0, 0)


def _excluded(path: str) -> bool:
    """Whether `COPY . .` would leave this path out. Last matching pattern wins, and a
    file inside an excluded directory is excluded with it."""
    pats = _patterns()
    parts = path.split("/")
    for i in range(len(parts)):
        prefix = "/".join(parts[: i + 1])
        verdict = False
        for pat in pats:
            negated = pat.startswith("!")
            if _match(pat[1:] if negated else pat, prefix):
                verdict = not negated
        if verdict:
            return True
    return False


def test_nested_credentials_and_local_stores_never_reach_the_image():
    """A key or a local database in a SUBDIRECTORY must be excluded, not just at the root.

    The image is built with `COPY . .` and pushed to ECR, and a git-ignored file leaves no
    trace anywhere else either — deploy.sh's dirty check reads `git status`, which by
    design never lists an ignored path. So the depth-crossing form is what actually
    protects an APNs .p8 or a Firebase admin JSON dropped somewhere while testing.
    """
    for path in [
        "app/community/__pycache__/db.cpython-311.pyc",
        "app/library/providers/pdmx.pyc",
        "app/community/tentacle-firebase-adminsdk-9f2.json",
        "app/community/my-service-account.json",
        "app/community/tentacle-fb1c4-0123456789ab.json",  # the GCP IAM console's name
        "app/community/service_account.json",
        "app/community/serviceAccount.json",
        "app/community/credentials.json",
        "app/community/tunnel-credentials.json",
        "app/community/.envrc",
        "app/library/.env.production",
        "keys/AuthKey_ABC123.p8",
        "app/community/apns.pem",
        "app/library/local.env",
        "app/library/.env",
        "app/library/scratch.db",
        "_analytics/events.db",
        "_student/store.db",
        "app/.DS_Store",
    ]:
        assert _excluded(path), f"{path} would be baked into the image"


def test_what_the_server_reads_at_runtime_still_ships():
    """The other half: the exclusions must not take anything the running app needs."""
    for path in [
        "app/main.py",
        "requirements.txt",
        "requirements.lock.txt",
        "migrations/0001_initial.sql",
        "scores/twinkle.musicxml",
        "seed_catalog.db",  # re-included after **/*.db — the whole library catalog
        "app/audio/samples/violin_A4.wav",  # the Listen preview's instrument samples
    ]:
        assert not _excluded(path), f"{path} is needed at runtime but would be excluded"


# --- the image ---------------------------------------------------------------------


def _instructions(name: str) -> list[str]:
    out = []
    for line in DOCKERFILE.splitlines():
        stripped = line.strip()
        if stripped.upper().startswith(name + " "):
            out.append(stripped)
    return out


def test_the_api_does_not_serve_as_root():
    """ffmpeg decodes anonymous uploads in this container; it must not do so as uid 0.

    /analyze is unauthenticated (only per-IP budgeted) and hands every uploaded byte to
    ffmpeg, whose demuxers are a recurring source of memory-corruption bugs. As root on a
    writable image, code that got out of the decoder could rewrite /app's own source and
    outlive the request. The USER has to come after the COPYs, or the build's own file
    operations run unprivileged and fail.
    """
    users = _instructions("USER")
    assert users, "the image runs as root — no USER instruction"
    assert users[-1].split()[1] not in ("root", "0"), users[-1]

    lines = [ln.strip() for ln in DOCKERFILE.splitlines()]
    assert lines.index(users[-1]) > max(
        i for i, ln in enumerate(lines) if ln.upper().startswith("COPY ")
    ), "USER comes before a COPY, so the build would copy as an unprivileged user"


def test_the_paths_written_at_runtime_are_outside_the_source_tree():
    """Nothing the process writes may live in /app, or /app has to be writable by it.

    Two things write while serving: SQLite opens the library catalog in WAL mode and
    creates its sidecars beside the file, and the First Songs seed materialises MusicXML
    into the source root on boot. Both are pointed out of /app here — that is what lets
    the app user own no part of its own code.
    """
    env = dict(
        pair.split("=", 1)
        for line in DOCKERFILE.replace("\\\n", " ").splitlines()
        if line.strip().startswith("ENV ")
        for pair in line.strip()[4:].split()
        if "=" in pair
    )
    for var in ("TENTACLE_LIBRARY_DB", "TENTACLE_LIB_FIRSTSONGS_ROOT"):
        assert var in env, f"{var} is unset, so it defaults to a path under /app"
        assert not env[var].startswith("/app/"), f"{var}={env[var]} is inside the source tree"


def test_the_dependency_install_cannot_fall_back_to_a_source_build():
    """requirements.txt's header promises a wheels-only install; the build must enforce it.

    Transitive versions float inside their parents' ranges, so a release that publishes
    an sdist hours before its wheel gets compiled instead — in an image with no compiler
    (the python:<X.Y>-slim base plus three runtime libs). Without the flag that is a
    failed deploy with a confusing message; with it, pip names the package that has no
    wheel.
    """
    installs = [ln for ln in DOCKERFILE.splitlines() if "pip install" in ln]
    reqs = [ln for ln in installs if "requirements" in ln]
    assert reqs, "no pip install of the requirements"
    for line in reqs:
        assert "--only-binary=:all:" in line, line


# --- the lock: CI and the image install the same set -----------------------------------

REQS = (SERVER / "requirements.txt").read_text()
LOCK = (SERVER / "requirements.lock.txt").read_text()
CI = (SERVER.parents[1] / ".github" / "workflows" / "ci.yml").read_text()


def _pins(text: str) -> dict[str, str]:
    """name → version for every `name==version` line; extras stripped, names normalised."""
    import re

    out: dict[str, str] = {}
    for ln in text.splitlines():
        ln = ln.split("#", 1)[0].strip()
        m = re.match(r"^([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?==(\S+)$", ln)
        if m:
            out[m.group(1).lower().replace("_", "-")] = m.group(2)
    return out


def test_the_image_and_ci_install_the_lock_not_the_floating_set():
    """No lockfile meant the venv CI resolved and the wheels the Dockerfile installed could
    drift apart silently — sub-dependencies float inside their parents' ranges, and the
    two are resolved on different days on different machines. Both now install
    requirements.lock.txt, and a test rather than a convention keeps them there."""
    assert any("requirements.lock.txt" in ln and "pip install" in ln for ln in DOCKERFILE.splitlines()), (
        "the Dockerfile must install requirements.lock.txt"
    )
    assert "requirements.lock.txt" in CI and "-r requirements.lock.txt" in CI, (
        "CI's venv must install requirements.lock.txt"
    )
    # And the venv cache key must move when either file does, or an edited pin reuses a
    # stale venv (see the cache-key comment in ci.yml).
    assert "requirements.txt requirements.lock.txt" in CI


def test_every_direct_pin_is_in_the_lock_at_the_same_version():
    """requirements.txt is the human-edited list; the lock is its resolution. Editing one
    without regenerating the other is exactly the drift the lock exists to stop, so it
    fails here — with the line to fix — rather than in production."""
    direct, locked = _pins(REQS), _pins(LOCK)
    assert direct, "requirements.txt has no exact pins?"
    assert len(locked) > len(direct), "the lock should carry the transitive set too"
    wrong = {
        name: (v, locked.get(name))
        for name, v in direct.items()
        if locked.get(name) != v
    }
    assert not wrong, (
        "requirements.txt and requirements.lock.txt disagree — run scripts/lock_requirements.sh:\n  "
        + "\n  ".join(f"{n}: requirements.txt says {a}, lock says {b}" for n, (a, b) in sorted(wrong.items()))
    )


def test_the_lock_was_resolved_from_this_requirements_txt():
    """The lock's header names the sha of the requirements.txt it was resolved from, and
    the Dockerfile says that line "can be checked" — but nothing checked it. Dependabot's
    pip updater treats requirements.lock.txt as one more requirements file and pin-edits
    it line by line without running the resolver, so a bump landed in both files with the
    header still naming the old sha, direct pins agreeing, and a transitive set no
    resolver ever produced. Any edit to requirements.txt that did not go through
    scripts/lock_requirements.sh is red here, with the command to run."""
    import hashlib
    import re

    claimed = re.search(r"^# From requirements\.txt pins @ sha256 ([0-9a-f]{12})\.", LOCK, re.M)
    assert claimed, "the lock lost its provenance header — regenerate it with the script"
    # The same normalisation the script applies: the pins, with comments and blank lines
    # stripped, so a prose edit to requirements.txt does not demand a re-resolve.
    pins = [
        ln.split("#", 1)[0].rstrip()
        for ln in REQS.splitlines()
        if ln.split("#", 1)[0].strip()
    ]
    actual = hashlib.sha256(("\n".join(pins) + "\n").encode()).hexdigest()[:12]
    assert claimed.group(1) == actual, (
        f"requirements.lock.txt was resolved from requirements.txt pins @ {claimed.group(1)}, "
        f"but they are now @ {actual} — run scripts/lock_requirements.sh and commit both"
    )


def test_the_image_installs_the_lock_as_a_closed_set():
    """The lock is the dependency closure, so the image must install it with --no-deps
    and then `pip check`: a lock resolved on a Mac that lacks a Linux-only transitive is
    otherwise quietly completed by an unpinned resolve at build time — a version nobody
    tested, in production, with no message. With the flag the gap is a `pip check`
    failure that names the package and stops the build before anything is pushed."""
    install = next(
        ln for ln in DOCKERFILE.splitlines() if "requirements.lock.txt" in ln and "pip install" in ln
    )
    assert "--no-deps" in install, f"the lock install resolves: {install.strip()}"
    assert "pip check" in DOCKERFILE, "nothing verifies the closed set is complete"


def test_no_file_claims_an_image_platform_the_task_does_not_run():
    """requirements.txt described the image as manylinux x86_64 while deploy.sh builds
    --platform linux/arm64 and ecs.yaml runs ARM64. The wheels-only install makes the
    platform load-bearing — a pin with no wheel for the real one stops the build — so
    the prose has to name the one the task runs."""
    import re

    ecs = (SERVER.parents[1] / "infra" / "aws" / "ecs.yaml").read_text()
    arch = re.search(r"CpuArchitecture:\s*(\w+)", ecs)
    assert arch, "ecs.yaml no longer states a CpuArchitecture"
    deploy = (SERVER / "deploy.sh").read_text()
    assert f"--platform linux/{arch.group(1).lower()}" in deploy, (
        "deploy.sh builds for a platform other than the task's"
    )
    if arch.group(1) == "ARM64":
        for rel in ("requirements.txt", "requirements.lock.txt", "Dockerfile"):
            assert "x86_64" not in (SERVER / rel).read_text(), (
                f"apps/server/{rel} still describes an x86_64 image; the task is ARM64"
            )


def test_the_lock_is_a_plain_pinned_list():
    """Nothing pip could interpret as anything but `name==version`: no editables, no
    URLs, no hashes-of-nothing, no index overrides — the image's install must not be
    steerable from this file."""
    for ln in LOCK.splitlines():
        body = ln.split("#", 1)[0].strip()
        if not body:
            continue
        assert "==" in body and not body.startswith("-"), f"not a plain pin: {ln!r}"
        assert "://" not in body and " @ " not in body, f"a URL in the lock: {ln!r}"


# --- the interpreter: one version, read from the Dockerfile ----------------------------
# The Python the server runs is decided in exactly one place, the Dockerfile's FROM line.
# The lock is resolved under it (which wheels exist depends on it), CI's venv is built by
# it, the runner is provisioned with it. Each of those used to spell the version itself,
# and the move off 3.11 is what found the copies: a lock the image could not install,
# a venv testing pins the image would never see. These tests hold every copy to the one.

PYTHON_VERSION = re.search(r"^FROM python:(\d+\.\d+)-slim", DOCKERFILE, re.M)
assert PYTHON_VERSION, "the Dockerfile no longer pins a python:<X.Y>-slim base — these tests read it"
PYTHON_VERSION = PYTHON_VERSION.group(1)


def test_the_version_reader_answers_with_the_dockerfile_s_interpreter():
    """infra/ci/python-version.sh is what CI and the lock script ask. If it read the
    wrong line — or a Dockerfile that had moved — everything downstream would agree
    with each other and disagree with the image."""
    out = subprocess.run(
        [str(SERVER.parents[1] / "infra" / "ci" / "python-version.sh")],
        capture_output=True, text=True, check=True,
    )
    assert out.stdout.strip() == PYTHON_VERSION


def test_the_lock_was_resolved_under_the_interpreter_the_image_runs():
    """The lock's header names the environment it was resolved in. A lock resolved
    under the previous interpreter can name transitives whose newest release now
    requires the newer one (scipy and contourpy moved exactly this way when the image
    went to 3.12), or hold ones that have no wheel for it — and the Dockerfile installs
    with --no-deps, so the mismatch is only ever found by the image build. Say it here,
    with the command."""
    resolved = re.search(r"^# Resolved \d{4}-\d{2}-\d{2} in: (python:?[\d.]+)", LOCK, re.M)
    assert resolved, "the lock lost its 'Resolved … in:' header — regenerate it with scripts/lock_requirements.sh"
    under = re.search(r"(\d+\.\d+)", resolved.group(1)).group(1)
    assert under == PYTHON_VERSION, (
        f"requirements.lock.txt was resolved under Python {under}; the image runs "
        f"{PYTHON_VERSION} — run scripts/lock_requirements.sh (with Docker) and commit the lock"
    )


def test_the_lock_script_resolves_under_the_dockerfile_s_interpreter(tmp_path):
    """Executed, not read: the script's fallback path is run against a Dockerfile that
    names an interpreter no real machine has, with a stub of exactly that interpreter
    on PATH and no docker. A script that still spelled its own version would ask for
    that one instead and stop at FATAL; the one that ships reads the Dockerfile and
    says so in the header."""
    root = tmp_path
    server = root / "apps" / "server"
    (server / "scripts").mkdir(parents=True)
    (root / "infra" / "ci").mkdir(parents=True)
    shutil.copy(SERVER / "scripts" / "lock_requirements.sh", server / "scripts" / "lock_requirements.sh")
    shutil.copy(SERVER.parents[1] / "infra" / "ci" / "python-version.sh", root / "infra" / "ci" / "python-version.sh")
    (server / "Dockerfile").write_text("FROM python:9.9-slim\n")
    (server / "requirements.txt").write_text("# a pin\nfoo==1.0\n")

    bindir = root / "bin"
    bindir.mkdir()
    _stub(bindir / "docker", "exit 1\n")  # no container runtime → the venv fallback
    # `python9.9 -m venv <dir>`: a venv whose pip answers `freeze` and accepts the rest.
    _stub(
        bindir / "python9.9",
        'venv="$3"\nmkdir -p "$venv/bin"\n'
        'printf \'#!/bin/sh\\ncase "$1" in freeze) echo "foo==1.0"; echo "bar==2.0";; esac\\nexit 0\\n\' > "$venv/bin/pip"\n'
        'chmod +x "$venv/bin/pip"\n',
    )
    out = subprocess.run(
        ["bash", str(server / "scripts" / "lock_requirements.sh")],
        capture_output=True, text=True, cwd=server,
        env={"PATH": f"{bindir}:/usr/bin:/bin", "HOME": str(root)},
    )
    assert out.returncode == 0, out.stdout + out.stderr
    lock = (server / "requirements.lock.txt").read_text()
    assert re.search(r"^# Resolved \d{4}-\d{2}-\d{2} in: python9\.9 venv", lock, re.M), lock
    assert "bar==2.0" in lock and "foo==1.0" in lock


# --- the scripts -------------------------------------------------------------------


def _stub(path: Path, body: str) -> None:
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


def _sandbox(tmp_path: Path, script: str) -> Path:
    """A copy of one of the scripts, with a stub bin/ ahead of it on PATH.

    Both scripts `cd "$(dirname "$0")"`, so a copy runs entirely inside tmp_path.
    """
    shutil.copy(SERVER / script, tmp_path / script)
    (tmp_path / "bin").mkdir(exist_ok=True)
    return tmp_path


def _run(tmp_path: Path, script: str, env: dict[str, str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["bash", str(tmp_path / script)],
        capture_output=True,
        text=True,
        cwd=tmp_path,
        env={
            "PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin",
            "HOME": str(tmp_path),
            **env,
        },
    )


def _run_sandbox(tmp_path: Path) -> Path:
    box = _sandbox(tmp_path, "run.sh")
    (box / ".venv" / "bin").mkdir(parents=True, exist_ok=True)
    (box / ".venv" / "bin" / "activate").write_text("")
    (box / "requirements.txt").write_text("")
    _stub(box / "bin" / "pip", "exit 0\n")
    _stub(box / "bin" / "uvicorn", 'echo "uvicorn $*"\n')
    return box


AURORA_DSN = (
    "postgresql://tentacle:pw@tentacle-db.cluster-c9x.us-east-1.rds.amazonaws.com:5432/tentacle"
)


def test_run_sh_is_reachable_from_the_phone_the_app_tells_you_to_use(tmp_path):
    """Device testing is a first-class workflow, and this script is the server it uses.

    The app's own Settings ▸ server-override help reads "On a phone, use your computer's
    address (e.g. http://192.168.1.20:8000)" — translated into de and fr — and README.md
    documents ./run.sh as what to start. Bound to loopback that phone gets
    connection-refused with nothing on screen anywhere to explain it, so the default has
    to stay on the network. What it says while doing it is the part that has to be there:
    a reloading server with /docs and open registration is not obvious from a prompt.
    """
    box = _run_sandbox(tmp_path)
    out = _run(box, "run.sh", {})
    assert "--host 0.0.0.0" in out.stdout, out
    assert "HOST=127.0.0.1" in out.stdout, "binds the network and does not say so"

    out = _run(box, "run.sh", {"HOST": "127.0.0.1"})
    assert "--host 127.0.0.1" in out.stdout, out


def test_run_sh_refuses_to_serve_production_to_the_network(tmp_path):
    """…and never network-reachable AND pointed at Aurora at the same time.

    The DSN reaches the process through the .env this script sources, so the two settings
    drift together silently; Aurora's own firewall is a single residential /32, i.e. this
    very machine, so nothing downstream would catch it either.
    """
    box = _run_sandbox(tmp_path)
    (box / ".env").write_text(f"DATABASE_URL={AURORA_DSN}\n")

    refused = _run(box, "run.sh", {"HOST": "0.0.0.0"})
    assert refused.returncode != 0
    assert "REFUSING" in refused.stderr, refused
    assert "uvicorn" not in refused.stdout

    # Loopback with the same .env is fine — that is ordinary migration/inspection work.
    assert "--host 127.0.0.1" in _run(box, "run.sh", {"HOST": "127.0.0.1"}).stdout

    # And it can be overridden deliberately, for a network you trust.
    allowed = _run(box, "run.sh", {"HOST": "0.0.0.0", "TENTACLE_ALLOW_REMOTE_DB_BIND": "1"})
    assert "--host 0.0.0.0" in allowed.stdout, allowed


def _store_env_vars() -> set[str]:
    """Every TENTACLE_*_DB name a store resolves its DSN from, read out of the source."""
    import re

    found = set()
    for src in (SERVER / "app").rglob("*.py"):
        found.update(re.findall(r'resolve_dsn\([^)]*"(TENTACLE_[A-Z_]+_DB)"', src.read_text()))
    return found


def test_run_sh_refuses_aurora_reached_through_any_store_s_own_variable(tmp_path):
    """The guard named the first three stores' variables and nothing else, so a .env
    that reached the production database only through TENTACLE_LIBRARY_USER_DB — the
    natural thing while debugging the library sync — bound the network and served the
    production marks, shelf and scan tables to the café. Every variable a store resolves
    a DSN from has to trip it; the list is derived from the source so the next store is
    covered the day it exists."""
    names = _store_env_vars()
    assert {"TENTACLE_LESSONS_DB", "TENTACLE_LIBRARY_USER_DB"} <= names, names
    for var in sorted(names):
        (tmp_path / var).mkdir()
        box = _run_sandbox(tmp_path / var)
        (box / ".env").write_text(f"{var}={AURORA_DSN}\n")
        refused = _run(box, "run.sh", {"HOST": "0.0.0.0"})
        assert refused.returncode != 0, f"{var} pointed at Aurora and run.sh bound the network"
        assert "REFUSING" in refused.stderr, (var, refused.stderr)


def _deploy_sandbox(tmp_path: Path) -> Path:
    box = _sandbox(tmp_path, "deploy.sh")
    (box / "app").symlink_to(SERVER / "app")
    _stub(box / "bin" / "aws", "exit 0\n")
    _stub(
        box / "bin" / "docker",
        'if [ "$1" = "info" ]; then exit 0; fi\n'
        'echo "docker $*" >> "$PWD/docker.log"\n'
        "exit 0\n",
    )
    # git is left OUT of the stub bin on purpose: the provenance block runs after the
    # catalog gate, so the real git failing in a non-repo stops the script there — well
    # past everything under test, and without touching ECR or the live service.
    return box


def _catalog(path: Path, rows: int) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(
        "CREATE VIRTUAL TABLE IF NOT EXISTS scores USING fts5("
        "title, composer, genre, instrument, uid UNINDEXED, source UNINDEXED);"
    )
    for i in range(rows):
        conn.execute(
            "INSERT INTO scores (title, composer, genre, instrument, uid, source)"
            " VALUES (?, '', '', 'violin', ?, 'pdmx')",
            (f"score {i}", f"pdmx:{i}"),
        )
    conn.commit()
    conn.close()


def test_deploy_refuses_a_missing_catalog_but_offers_a_way_through(tmp_path):
    """The curated library catalog is the one build input that is not in git.

    It is derived from a multi-gigabyte corpus, so only a machine that has it can build
    one — and the person who deploys is not necessarily that machine. The old check
    exited 1 naming a command that needs the corpus, which is not a way forward for
    anyone who lacks it; a queue that regularly holds privacy fixes must not be stopped
    by a missing dataset.
    """
    box = _deploy_sandbox(tmp_path)
    out = _run(box, "deploy.sh", {})
    assert out.returncode != 0
    assert "no library catalog" in out.stdout
    assert "TENTACLE_SEED_CATALOG" in out.stdout, "no way in for someone sent the file"
    assert "TENTACLE_DEPLOY_WITHOUT_LIBRARY=1" in out.stdout, "no way to ship without it"
    assert not (box / "seed_catalog.db").exists()

    out = _run(box, "deploy.sh", {"TENTACLE_DEPLOY_WITHOUT_LIBRARY": "1"})
    assert "library catalog: 0 scores" in out.stdout, out
    assert (box / "seed_catalog.db").exists(), "the build would fail on the missing COPY"


def test_deploy_refuses_a_catalog_that_is_not_one(tmp_path):
    """Existence is not the test — an empty file used to pass it.

    The check was `[ ! -f ... ]`, so any file at that path produced an image whose
    /library search silently returns nothing: no error in the build, none at boot, and
    none at request time either.
    """
    box = _deploy_sandbox(tmp_path)
    empty = box / "empty_catalog.db"
    _catalog(empty, rows=0)
    out = _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(empty)})
    assert out.returncode != 0
    assert "0 scores" in out.stdout, out

    truncated = box / "truncated.db"
    truncated.write_bytes(b"not a database, 40 random bytes would do")
    out = _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(truncated)})
    assert out.returncode != 0
    assert "not a readable library catalog" in out.stdout, out
    # …and, like every other refusal here, it has to name a way forward.
    assert "TENTACLE_SEED_CATALOG" in out.stdout, "no way in for someone sent another copy"
    assert "TENTACLE_DEPLOY_WITHOUT_LIBRARY=1" in out.stdout, "no way to ship without it"

    real = box / "curated.db"
    _catalog(real, rows=3)
    out = _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(real)})
    assert "library catalog: 3 scores" in out.stdout, out


def test_a_broken_catalog_is_not_a_dead_end_either(tmp_path):
    """The escape hatch has to cover a file that IS there and cannot be read.

    A truncated or half-copied catalog is the likeliest way to be holding a bad one now
    that the file is passed hand to hand between machines, and this is exactly the dead
    end the deliberate-empty path exists to remove: a private dataset standing between a
    merged privacy fix and production, with nothing but an exit 1 to show for it.
    """
    box = _deploy_sandbox(tmp_path)
    truncated = box / "truncated.db"
    truncated.write_bytes(b"not a database, 40 random bytes would do")

    out = _run(
        box,
        "deploy.sh",
        {"TENTACLE_SEED_CATALOG": str(truncated), "TENTACLE_DEPLOY_WITHOUT_LIBRARY": "1"},
    )
    assert "library catalog: 0 scores" in out.stdout, out
    assert (box / "seed_catalog.db").exists(), "the build would fail on the missing COPY"
    # And what it built is a real catalog, not the unreadable file copied through.
    assert sqlite3.connect(box / "seed_catalog.db").execute(
        "select count(*) from scores"
    ).fetchone()[0] == 0


def test_the_catalog_checks_run_on_this_repo_s_interpreter(tmp_path):
    """Both probes must use ./.venv/bin/python, not whatever python3 is on PATH.

    The catalog's one table is an fts5 virtual table, so `select count(*) from scores`
    needs an sqlite3 built with FTS5. A deployer's system python3 need not have one, and
    the failure would read as a corrupt catalog — the gate written to unblock them
    blocking them instead, pointing at the wrong thing.
    """
    box = _deploy_sandbox(tmp_path)
    venv = box / ".venv" / "bin"
    venv.mkdir(parents=True)
    _stub(venv / "python", 'echo used >> "$PWD/venv-python.log"\nexec /usr/bin/python3 "$@"\n')

    real = box / "curated.db"
    _catalog(real, rows=2)
    out = _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(real)})
    assert "library catalog: 2 scores" in out.stdout, out
    assert (box / "venv-python.log").exists(), "a bare python3 from PATH read the catalog"


def test_the_baked_catalog_is_stored_once(tmp_path):
    """Ownership comes from the COPY, because a chown afterwards re-stores the file.

    Every layer is content, and `chown -R` rewrites what it touches: a chown after the
    catalog COPY puts a second copy of a 66 MB file in every image — in a registry this
    commit just told to keep five of them.
    """
    lines = [ln.strip() for ln in DOCKERFILE.splitlines()]
    copy = next(ln for ln in lines if ln.upper().startswith("COPY") and "seed_catalog.db" in ln)
    assert "--chown" in copy, copy
    after = lines[lines.index(copy):]
    assert not [ln for ln in after if ln.upper().startswith("RUN") and "chown -R" in ln], (
        "a recursive chown after the catalog COPY stores the catalog twice"
    )


def test_the_dirty_stamp_deploy_can_emit_is_documented(tmp_path):
    """deploy.sh can stamp a sha the pending-list command cannot parse; say how to read it.

    /v1/health reports the stamp verbatim and PENDING_DEPLOYS.md tells the next deployer
    to paste it into `git log <sha>..origin/main`. `<sha>-dirty` is not a valid rev, so
    that command errors out instead of listing anything — at the one moment (a build with
    uncommitted work in it) when knowing what is live matters most.
    """
    deploy = (SERVER / "deploy.sh").read_text()
    assert 'DIRTY="-dirty"' in deploy, "the producer no longer emits a suffix"
    queue = (SERVER / "PENDING_DEPLOYS.md").read_text()
    assert "-dirty" in queue and "%-dirty" in queue, "the consumer document does not handle it"


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True,
        env={"PATH": "/usr/bin:/bin", "HOME": str(cwd),
             "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
             "GIT_COMMITTER_EMAIL": "t@t"},
    ).stdout.strip()


def _repo_sandbox(tmp_path: Path) -> Path:
    """A deploy sandbox that is also a git repository with one clean commit, so the
    script gets past the catalog gate and into the provenance block. docker and aws
    are stubs; curl is stubbed too, because the roll's confirmation loop otherwise
    polls the real production host for two minutes."""
    box = _deploy_sandbox(tmp_path)
    _catalog(box / "curated.db", rows=1)
    _stub(box / "bin" / "curl", "exit 0\n")
    _stub(box / "bin" / "sleep", "exit 1\n")   # ends the confirmation loop at once
    _git(box, "init", "-q", "-b", "main")
    (box / ".gitignore").write_text("*\n!.gitignore\n!deploy.sh\n")
    _git(box, "add", ".gitignore", "deploy.sh")
    _git(box, "commit", "-q", "-m", "init")
    return box


def _deploy_from_repo(box: Path, env: dict[str, str]) -> subprocess.CompletedProcess:
    return _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(box / "curated.db"), **env})


def _built(box: Path) -> bool:
    log = box / "docker.log"
    return log.exists() and "build" in log.read_text()


def test_deploy_stops_when_origin_main_cannot_be_checked(tmp_path):
    """An origin that cannot be fetched used to be an echo, and origin/main not
    resolving then skipped the ancestry check entirely — production came to run a sha
    that exists on no branch on GitHub, and every `git log <live sha>..origin/main`
    recipe in PENDING_DEPLOYS.md died on it. The deploy has the network (it pushes to
    ECR two steps later), so a failed fetch means origin is not the repository the
    queue is written against, and that stops the build."""
    box = _repo_sandbox(tmp_path)          # no remote at all
    out = _deploy_from_repo(box, {})
    assert out.returncode != 0
    assert "FATAL" in out.stdout and "origin" in out.stdout, out.stdout
    assert not _built(box), "built an image whose ancestry nobody checked"
    assert "TENTACLE_DEPLOY_ANY_COMMIT=1" in out.stdout, "no deliberate way through"

    # The override still exists for a deliberate off-repo build, and says so.
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert "WARNING" in out.stdout, out.stdout
    assert _built(box)


def test_deploy_refuses_an_origin_that_is_not_the_canonical_repository(tmp_path):
    """`on origin/main` proves nothing when origin is a fork or a local mirror: a merge
    commit made there passes --is-ancestor cleanly and GitHub has never seen it. The
    queue is derived against github.com/29ken/tentacle, so that is the only origin a
    deploy may check against."""
    box = _repo_sandbox(tmp_path)
    mirror = tmp_path / "mirror.git"
    _git(tmp_path, "clone", "-q", "--bare", str(box), str(mirror))
    _git(box, "remote", "add", "origin", str(mirror))
    out = _deploy_from_repo(box, {})
    assert out.returncode != 0
    assert "FATAL" in out.stdout and "29ken/tentacle" in out.stdout, out.stdout
    assert not _built(box)

    # Canonical URLs pass the name check (the fetch then runs against the mirror, which
    # is fine here — it holds this very commit).
    for url in ("git@github.com:29ken/tentacle.git", "https://github.com/29ken/tentacle"):
        _git(box, "remote", "set-url", "origin", url)
        _git(box, "remote", "set-url", "--push", "origin", url)
        _git(box, "config", f"remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
        _git(box, "fetch", "-q", str(mirror), "main:refs/remotes/origin/main")
        # The fetch in the script would hit GitHub; point it at the mirror via a stub.
        _stub(box / "bin" / "git",
              'if [ "$1" = "fetch" ]; then exit 0; fi\nexec /usr/bin/git "$@"\n')
        out = _deploy_from_repo(box, {})
        assert "FATAL" not in out.stdout, (url, out.stdout)
        assert _built(box), (url, out.stdout)
        (box / "docker.log").unlink()


def test_deploy_names_the_sha_it_replaced_when_the_roll_does_not_take(tmp_path):
    """The way back from a bad roll is the image that was live before it — and that
    sha is only knowable BEFORE update-service, because afterwards /v1/health answers
    for whichever task the balancer reaches. Capture it first, and put it in the
    failure text, so the person staring at a red deploy is not sent to guess."""
    box = _repo_sandbox(tmp_path)
    _stub(box / "bin" / "curl", 'echo \'{"status":"ok","sha":"cafe0000-was-live"}\'\n')
    # A clock that jumps past the deadline on its second reading, so the confirmation
    # loop gives up (the stub curl keeps answering with the OLD sha) without waiting.
    _stub(box / "bin" / "date",
          'if [ -f "$PWD/date.tick" ]; then echo 9999999; else touch "$PWD/date.tick"; echo 1000; fi\n')
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert out.returncode != 0
    assert "live before this roll: sha cafe0000-was-live" in out.stdout, out.stdout
    assert "cafe0000-was-live" in out.stderr, out.stderr


def test_deploy_fetches_the_published_catalog_when_there_is_no_local_one(tmp_path):
    """The catalog's canonical home is the scores bucket, not somebody's laptop.

    A machine with no local copy asks S3 before it asks the person — so the deploy
    dead-end that needed the corpus, or a file sent by hand, is now the fallback
    rather than the first thing that happens. The file is the test, not `aws`'s exit
    code: a stubbed or mis-profiled `aws` exits 0 having written nothing.
    """
    box = _deploy_sandbox(tmp_path)
    published = tmp_path / "published.db"
    _catalog(published, 7)
    # An `aws` that behaves: `s3 cp <src> <dst>` lands the published catalog at <dst>.
    _stub(
        box / "bin" / "aws",
        'if [ "$1" = "s3" ] && [ "$2" = "cp" ]; then cp "%s" "$4"; fi\nexit 0\n' % published,
    )
    out = _run(box, "deploy.sh", {})
    assert "fetching the published one" in out.stdout, out.stdout
    assert "library catalog: 7 scores" in out.stdout, out.stdout
    assert (box / "_library" / "library_curated.db").exists(), "kept locally for next time"


def test_a_hand_delivered_catalog_is_not_second_guessed_by_the_fetch(tmp_path):
    """TENTACLE_SEED_CATALOG names a file on purpose; a missing one is that person's
    error to see, not something to paper over with whatever S3 holds."""
    box = _deploy_sandbox(tmp_path)
    _stub(box / "bin" / "aws", 'echo "aws $*" >> "$PWD/aws.log"\nexit 0\n')
    out = _run(box, "deploy.sh", {"TENTACLE_SEED_CATALOG": str(tmp_path / "nope.db")})
    assert out.returncode != 0
    assert "no library catalog" in out.stdout
    log = (box / "aws.log").read_text() if (box / "aws.log").exists() else ""
    assert "s3 cp" not in log, "must not have gone to S3 behind an explicit path"


def test_the_publish_script_refuses_an_empty_or_unreadable_catalog(tmp_path):
    (tmp_path / "scripts").mkdir()
    box = _sandbox(tmp_path, "scripts/publish_catalog.sh")
    _stub(box / "bin" / "aws", 'echo "aws $*" >> "$PWD/aws.log"\nexit 0\n')
    empty = tmp_path / "empty.db"
    _catalog(empty, 0)
    out = _run(box, "scripts/publish_catalog.sh", {"TENTACLE_SEED_CATALOG": str(empty)})
    assert out.returncode != 0 and "refusing to publish" in out.stdout, out.stdout
    assert not (box / "aws.log").exists()

    good = tmp_path / "good.db"
    _catalog(good, 3)
    out = _run(box, "scripts/publish_catalog.sh", {"TENTACLE_SEED_CATALOG": str(good)})
    assert out.returncode == 0, out.stdout + out.stderr
    log = (box / "aws.log").read_text()
    assert "s3 cp" in log and "catalog/library_curated.db" in log, log
    # The by-content copy lands under the prefix storage.yaml's lifecycle rule expires
    # — and only there, or it is a copy that never expires.
    assert re.search(r"s3 cp \S+ s3://\S+/catalog/versions/library_curated\.[0-9a-f]{12}\.db", log), log


def test_the_health_check_start_period_outlasts_a_cold_boot():
    """uvicorn opens no port until the lifespan returns, and the lifespan runs every
    job reconcile synchronously — each opens a pooled connection and, on a paused or
    unreachable Aurora, waits out POOL_TIMEOUT before its error is caught. A start
    period shorter than that budget lets three 30-second failures kill a task that
    was going to serve, the circuit breaker rolls back, and because the timing is
    structural it rolls back the next deploy and every Spot replacement too. The
    floor is derived: one POOL_TIMEOUT per synchronous reconcile in lifespan plus
    the import of the audio stack on half a core; the ceiling is what ECS accepts."""
    import re

    from app import db_pg

    infra = SERVER.parents[1] / "infra" / "aws"
    lifespan = _lifespan_source()
    reconciles = lifespan.count(".reclaim_orphans()")
    assert reconciles >= 1, "lifespan no longer reconciles jobs — re-derive this floor"
    floor = reconciles * db_pg.POOL_TIMEOUT_DEFAULT + 30

    health = re.search(
        r"HealthCheck:\n(?:\s+.*\n)*?\s+StartPeriod:\s*(\d+)", (infra / "ecs.yaml").read_text()
    )
    assert health, "ecs.yaml's api container lost its HealthCheck StartPeriod"
    start_period = int(health.group(1))
    assert start_period >= floor, (
        f"StartPeriod {start_period}s cannot cover {reconciles} synchronous reconcile(s) "
        f"of up to {db_pg.POOL_TIMEOUT_DEFAULT:.0f}s each plus the cold import — "
        f"needs at least {floor:.0f}s"
    )
    assert start_period <= 300, "ECS rejects a StartPeriod above 300 s"


def _lifespan_source() -> str:
    """The body of main.lifespan — what runs before uvicorn will accept a connection."""
    import inspect

    from app import main

    return inspect.getsource(main.lifespan)


def test_the_cloudflared_pin_and_the_stack_agree():
    """Dependabot watches infra/aws/pins/cloudflared.Dockerfile; the stack reads
    infra/aws/ecs.yaml. A bump lands in the first and this fails until someone moves
    the second — which is the whole point: the tunnel only changes with a stack update
    somebody chose to run, and the version is written in two places that cannot drift."""
    import re

    infra = SERVER.parents[1] / "infra" / "aws"
    pin = re.search(r"^FROM\s+(\S+)", (infra / "pins" / "cloudflared.Dockerfile").read_text(), re.M)
    assert pin, "the pin file must have exactly one FROM line"
    default = re.search(r"CloudflaredImage:\s*\n\s*Type: String\s*\n\s*Default:\s*(\S+)",
                        (infra / "ecs.yaml").read_text())
    assert default, "ecs.yaml must pin CloudflaredImage with a Default"
    assert pin.group(1) == default.group(1), (
        f"pins/cloudflared.Dockerfile says {pin.group(1)} but ecs.yaml's default is "
        f"{default.group(1)} — move the ecs.yaml default to match, then update the stack"
    )
    assert not pin.group(1).endswith(":latest")


# --- rolling back --------------------------------------------------------------------
# The task definition only ever names ':latest', so "the previous image" is reachable
# only by moving that tag inside the registry. Nothing else in the account can do it:
# the circuit breaker re-launches the previous task definition, which says ':latest'
# too, and every hand-registered revision would drift the stack.


def _rollback_sandbox(tmp_path: Path, registry: dict[str, str]) -> Path:
    """A deploy sandbox whose stub aws answers batch-get-image from `registry`
    (tag → manifest), logs every call, and whose stub curl reports the sha ':latest'
    was last pointed at — the way /v1/health would once the roll took."""
    box = _deploy_sandbox(tmp_path)
    lines = ['echo "aws $*" >> "$PWD/aws.log"', 'case "$*" in']
    for tag, manifest in registry.items():
        lines.append(f'  *batch-get-image*imageTag={tag}*) echo "{manifest}" ;;')
    lines.append('  *batch-get-image*) echo "None" ;;')
    lines.append('  *put-image*) echo "$*" | sed -n "s/.*--image-manifest //p" > "$PWD/latest" ;;')
    lines.append("esac")
    lines.append("exit 0")
    _stub(box / "bin" / "aws", "\n".join(lines) + "\n")
    # The database probe after the sha match gets the healthy 4xx — the rolled-back
    # image is the one that worked — so the rollback is judged on the re-tag alone.
    _stub(
        box / "bin" / "curl",
        'case "$*" in\n'
        '  *community/login*) printf 403 ;;\n'
        '  *) if [ -f "$PWD/latest" ]; then '
        'echo "{\\"status\\":\\"ok\\",\\"sha\\":\\"$(cat "$PWD/latest" | sed s/manifest-of-//)\\"}"; fi ;;\n'
        "esac\n",
    )
    _stub(box / "bin" / "sleep", "exit 1\n")
    return box


def test_rollback_moves_latest_to_the_named_sha_and_rolls_without_a_build(tmp_path):
    """A failed deploy used to end with "point the service back at it" and no way to:
    the sha tag was pushed by every deploy, but the only task definition says ':latest'
    and no runbook turned a sha into anything the service could run. The way back is
    re-pointing ':latest' at the sha's manifest in ECR and rolling — no Docker, no git,
    no rebuild on a machine that has the corpus and SSO."""
    box = _rollback_sandbox(tmp_path, {"good0001": "manifest-of-good0001"})
    out = subprocess.run(
        ["bash", str(box / "deploy.sh"), "--rollback", "good0001"],
        capture_output=True, text=True, cwd=box,
        env={"PATH": f"{box / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(box)},
    )
    assert out.returncode == 0, out.stdout + out.stderr
    log = (box / "aws.log").read_text()
    assert "ecr put-image" in log and "--image-tag latest" in log, log
    assert "--image-manifest manifest-of-good0001" in log, log
    assert "ecs update-service" in log and "--force-new-deployment" in log, log
    assert log.index("put-image") < log.index("update-service"), "rolled before re-tagging"
    assert not _built(box), "a rollback must not rebuild"
    assert "running sha good0001" in out.stdout, out.stdout


def test_rollback_refuses_a_sha_the_registry_no_longer_holds(tmp_path):
    """ecr.yaml keeps the last few sha tags only. Rolling the service after failing to
    move ':latest' would re-pull whatever ':latest' is — the bad image — and report a
    rollback that never happened."""
    box = _rollback_sandbox(tmp_path, {})
    out = subprocess.run(
        ["bash", str(box / "deploy.sh"), "--rollback", "gone0000"],
        capture_output=True, text=True, cwd=box,
        env={"PATH": f"{box / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(box)},
    )
    assert out.returncode != 0
    assert "FATAL" in out.stderr and "gone0000" in out.stderr, out.stderr
    log = (box / "aws.log").read_text()
    assert "update-service" not in log, "rolled the service with :latest unmoved"
    assert "put-image" not in log


def test_the_failure_text_hands_the_deployer_the_rollback_command(tmp_path):
    """The sha live before the roll is captured for one reason: so the person staring
    at a red deploy can type one command. That command has to exist and be named."""
    box = _repo_sandbox(tmp_path)
    _stub(box / "bin" / "curl", 'echo \'{"status":"ok","sha":"cafe0000-was-live"}\'\n')
    _stub(box / "bin" / "date",
          'if [ -f "$PWD/date.tick" ]; then echo 9999999; else touch "$PWD/date.tick"; echo 1000; fi\n')
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert out.returncode != 0
    assert "./deploy.sh --rollback cafe0000-was-live" in out.stderr, out.stderr
    assert "Rolling back" in (SERVER / "DEPLOY.md").read_text(), "the section the text cites"


def _curl_wedged_until_rolled(box: Path, sha: str) -> None:
    """A curl for a service whose task holds /v1/health open past the timeout until the
    roll replaces it — curl's exit 28, no body — and answers `sha` once the stub aws
    has run update-service. Every other health-shaped request is refused (exit 7);
    the database probe gets the healthy 4xx."""
    _stub(
        box / "bin" / "curl",
        'case "$*" in\n'
        '  *community/login*) printf 403 ;;\n'
        '  *v1/health*) if grep -q update-service "$PWD/aws.log" 2>/dev/null; then '
        f'echo "{{\\"status\\":\\"ok\\",\\"sha\\":\\"{sha}\\"}}"; else exit 28; fi ;;\n'
        '  *) exit 7 ;;\n'
        "esac\n",
    )


def test_rollback_survives_a_task_that_never_answers_health(tmp_path):
    """The task a rollback replaces is the one that hangs, so /v1/health timing out
    before the roll is the normal case, not a corner. The script runs under
    `set -euo pipefail`, and the sha capture is a curl pipeline assigned to a
    variable: a transport failure there exited the whole script with curl's status
    and no message — after ':latest' had been re-pointed, before the service was
    rolled. Nothing printed, nothing rolled, and the next Spot reclaim would have
    pulled the moved tag on its own."""
    box = _rollback_sandbox(tmp_path, {"good0001": "manifest-of-good0001"})
    _curl_wedged_until_rolled(box, "good0001")
    out = subprocess.run(
        ["bash", str(box / "deploy.sh"), "--rollback", "good0001"],
        capture_output=True, text=True, cwd=box,
        env={"PATH": f"{box / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(box)},
    )
    assert out.returncode == 0, f"exit {out.returncode}\n{out.stdout}{out.stderr}"
    assert "live before this roll: sha unknown" in out.stdout, out.stdout
    log = (box / "aws.log").read_text()
    assert "ecs update-service" in log, "re-pointed :latest and then never rolled"
    assert "running sha good0001" in out.stdout, out.stdout


def test_a_deploy_whose_live_task_cannot_be_reached_still_rolls_and_says_so(tmp_path):
    """Same trap on the deploy path, one step later: the capture runs after
    `docker push :latest` and before update-service, so a health endpoint that
    cannot be reached for eight seconds left a new image at ':latest' that nothing
    had rolled and nothing had reported. The sha is a courtesy for the failure text;
    not knowing it is "unknown", not an exit."""
    box = _repo_sandbox(tmp_path)
    _stub(box / "bin" / "aws", 'echo "aws $*" >> "$PWD/aws.log"\nexit 0\n')
    _curl_wedged_until_rolled(box, _git(box, "rev-parse", "HEAD"))
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert out.returncode == 0, f"exit {out.returncode}\n{out.stdout}{out.stderr}"
    assert "live before this roll: sha unknown" in out.stdout, out.stdout
    assert "matches this roll" in out.stdout and "reaches Postgres" in out.stdout, out.stdout


def _curl_answering(box: Path, login_status: str) -> None:
    """A curl that reports the sandbox's own HEAD as the live sha (the roll took) and
    answers the database-backed probe with `login_status`."""
    _stub(
        box / "bin" / "curl",
        'case "$*" in\n'
        f'  *community/login*) printf "{login_status}" ;;\n'
        '  *v1/health*) echo "{\\"status\\":\\"ok\\",\\"sha\\":\\"$(/usr/bin/git -C "$PWD" rev-parse HEAD)\\"}" ;;\n'
        '  *) printf 200 ;;\n'
        "esac\n",
    )


def test_a_task_that_reports_the_new_sha_but_cannot_reach_the_database_fails_the_deploy(tmp_path):
    """/v1/health is DB-free on purpose, so the sha match proves only that the roll
    took. A task with a stale DSN starts happily, reports the new sha, is called
    stable, drains the old good task, and 500s on every database route while the
    deploy prints done — the exact failure the confirm step's own comment described
    and could not see. One database-backed request after the sha match sees it."""
    box = _repo_sandbox(tmp_path)
    _curl_answering(box, "500")
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert out.returncode != 0, out.stdout
    assert "cannot reach the database" in out.stderr, out.stderr
    assert "--rollback" in out.stderr, out.stderr

    # A 4xx is the healthy answer: the account does not exist, or classic sign-in is
    # closed — either way a pooled connection was opened before the handler ran.
    _curl_answering(box, "403")
    out = _deploy_from_repo(box, {"TENTACLE_DEPLOY_ANY_COMMIT": "1"})
    assert out.returncode == 0, out.stdout + out.stderr
    assert "reaches Postgres" in out.stdout, out.stdout
