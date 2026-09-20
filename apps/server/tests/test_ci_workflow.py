"""Guards on the CI workflow itself (`.github/workflows/ci.yml`).

CI is the only thing standing between a change and `main`, and its own mistakes are
the ones nothing catches: a change filter that routes a CloudFormation edit to the
JavaScript suite still reports green, and an action pinned to a movable tag looks
exactly like one pinned to a commit. So these tests read the shipped workflow and,
where the logic is shell, *execute the shell it ships* against made-up inputs —
stubbing `git` and `node` rather than paraphrasing what the step is supposed to do,
because a copy of the logic would go on passing after the real one regressed.

They live here because pytest is the only test harness in the repo that runs on a
change to `.github/`: the filter below sends any workflow edit to the server job.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[3]
WORKFLOW_PATH = REPO / ".github" / "workflows" / "ci.yml"
WORKFLOW_TEXT = WORKFLOW_PATH.read_text()
JOBS = yaml.safe_load(WORKFLOW_TEXT)["jobs"]

# The Python the server runs, from the one place that decides it — the Dockerfile's FROM
# line. CI, its venv helper and the runner provisioner are held to this below, and
# test_deploy_artifacts.py holds the lock to it.
PYTHON_VERSION = re.search(
    r"^FROM python:(\d+\.\d+)-slim", (REPO / "apps" / "server" / "Dockerfile").read_text(), re.M
).group(1)


def _step_running(job: str, needle: str) -> dict:
    """The one step of `job` whose shell mentions `needle`."""
    matches = [s for s in JOBS[job]["steps"] if needle in s.get("run", "")]
    assert len(matches) == 1, f"{needle!r} matches {len(matches)} steps of the {job} job"
    return matches[0]


def _classify(changed: list[str], tmp_path: Path) -> dict[str, str]:
    """Run the workflow's own change filter over a made-up list of changed files.

    The step gets its list from `git diff`, so a shell function shadows the binary —
    everything after that is the real script, deciding which jobs a PR touching those
    files would run.
    """
    step = next(s for s in JOBS["changes"]["steps"] if s.get("id") == "filter")
    out = tmp_path / "github_output"
    out.write_text("")
    script = 'git() { printf "%s\\n" "$FAKE_CHANGED"; }\n' + step["run"]
    subprocess.run(
        ["bash", "-c", script],
        check=True,
        capture_output=True,
        text=True,
        cwd=REPO,   # the step runs at the checkout root and reads infra/ci/ from there
        env={
            "PATH": os.environ["PATH"],
            "HOME": str(tmp_path),
            "GITHUB_OUTPUT": str(out),
            "BASE_SHA": "base",
            "HEAD_SHA": "head",
            "FAKE_CHANGED": "\n".join(changed),
        },
    )
    return dict(line.split("=", 1) for line in out.read_text().splitlines() if line)


def test_a_cloudformation_only_pr_is_linted_instead_of_vitested(tmp_path):
    """The templates are applied by hand, days after the merge, so nothing in the repo
    read them before the deploy did — while the PR that changed one spent fifteen
    minutes running the client suite over files it never opens."""
    assert _classify(["infra/aws/ecs.yaml"], tmp_path) == {
        "client": "false",
        "server": "false",
        "infra": "true",
    }


def test_the_change_filter_still_routes_everything_else(tmp_path):
    assert _classify(["apps/app/src/main.tsx"], tmp_path) == {
        "client": "true",
        "server": "false",
        "infra": "false",
    }
    assert _classify(["apps/server/app/main.py"], tmp_path) == {
        "client": "false",
        "server": "true",
        "infra": "false",
    }
    # Prose nothing reads can't break a build; the workflow is what's under test when
    # it changes. (docs/self-hosted-runner.md used to be the example here — until a test
    # started holding its job inventory to ci.yml, which is what moved it to the list.)
    assert _classify(["docs/PROJECT-NOTES.md", "LICENSE"], tmp_path) == {
        "client": "false",
        "server": "false",
        "infra": "false",
    }
    assert _classify([".github/workflows/ci.yml"], tmp_path) == {
        "client": "true",
        "server": "true",
        "infra": "true",
    }
    # The carve-out is for templates, not for PRs that happen to include one.
    assert _classify(["infra/aws/ecs.yaml", "apps/app/src/main.tsx"], tmp_path) == {
        "client": "true",
        "server": "false",
        "infra": "true",
    }


def test_a_pr_to_prose_the_server_suite_asserts_on_runs_the_server_suite(tmp_path):
    """"Prose can't break a build" is true of the build and false of the suite: tests
    hold PENDING_DEPLOYS.md's counts to its checkboxes, README.md to the server it
    documents, .gitignore to the credential names it must refuse, the npm lockfile to a
    licence allow-list, and the advisory gate to its own unit tests. A PR touching only one
    of those used to run no job at all and merge green (dependabot.yml alone did, in
    #986); the failure then surfaced on the next unrelated server PR, whose author
    debugged the wrong change. The lockfile is the sharpest case: the only PR shape
    that can add a GPL package is one that touches apps/app/package.json and the
    lockfile — client=true, server=false, licence gate skipped."""
    for only in (
        "apps/server/PENDING_DEPLOYS.md",
        "README.md",
        ".gitignore",
        ".github/dependabot.yml",
        "infra/ci/npm_audit_gate.py",
        "docs/ARCHITECTURE.md",
        # Two cap-sync recipes the docs suite reads that no other filter claims: a PR
        # editing only the skill or the sign-in doc ran no job at all.
        ".claude/skills/ios-run/SKILL.md",
        "apps/app/GOOGLE_SIGNIN.md",
    ):
        got = _classify([only], tmp_path)
        assert got["server"] == "true", (only, got)
    # The lockfile feeds the client build too, so that PR runs both.
    assert _classify(["apps/app/package.json", "package-lock.json"], tmp_path) == {
        "client": "true",
        "server": "true",
        "infra": "false",
    }
    # And the advisory gate is not the client's business.
    assert _classify(["infra/ci/audit.sh"], tmp_path)["client"] == "false"


# Literal repo paths in the test sources: `read("README.md")`, `REPO / "infra" / "ci" /
# "audit.sh"`, `SERVER / "deploy.sh"`, or a bare "docs/ARCHITECTURE.md" string.
_PATH_LITERAL = re.compile(
    r'read\("([^"]+)"\)'
    r'|(REPO|ROOT|SERVER)((?: / "[^"]+")+)'
    r'|"((?:apps|docs|infra|\.github)/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)"'
    r'|"((?:README|CLAUDE)\.md|\.gitignore|package(?:-lock)?\.json)"'
)


# Named by a test without ever being opened, so a change to the file cannot fail the
# test that names it: the paths test_docs.py hands to `git check-ignore` to prove they
# are tracked on purpose. The change filter's own sample inputs (`_classify([...])`) are
# the other such shape, and are cut out of the source before the scan.
_NAMED_NOT_OPENED = {
    "apps/app/.env.example",
    "apps/app/.env.production",
    "apps/app/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved",
}
_CLASSIFY_CALL = re.compile(r"_classify\(\[[^\]]*\]", re.S)


def _paths_the_suite_reads() -> set[str]:
    found: set[str] = set()
    for src in (REPO / "apps" / "server" / "tests").glob("*.py"):
        for m in _PATH_LITERAL.finditer(_CLASSIFY_CALL.sub("", src.read_text())):
            if m.group(1):
                found.add(m.group(1))
            elif m.group(2):
                base = "apps/server/" if m.group(2) == "SERVER" else ""
                found.add(base + "/".join(re.findall(r'"([^"]+)"', m.group(3))))
            else:
                found.add(m.group(4) or m.group(5))
    return {
        p for p in found
        if (REPO / p).is_file()
        and p not in _NAMED_NOT_OPENED
        and not p.startswith("apps/server/")          # routed by the server rule already
        and not p.startswith(".github/workflows/")    # a CI edit re-runs everything
        and not (p.startswith("infra/aws/") and p.endswith(".yaml"))  # the infra job's
    }


def test_every_file_the_server_suite_reads_routes_to_the_server_job(tmp_path):
    """The list in infra/ci/server-suite-reads is derived from these tests, and this is
    the derivation: every literal repo path a test opens must route a PR to the job
    that runs the test. Add the path to the list before adding the assertion, or the
    assertion is one a PR can break without ever running it.

    infra/aws/*.yaml is the deliberate exception: the templates get their own job, and
    the pin file the server suite checks them against is routed separately."""
    paths = _paths_the_suite_reads()
    assert {"README.md", ".gitignore", "package-lock.json", "infra/ci/audit.sh"} <= paths, (
        "the path scan lost the readers it exists for: " + ", ".join(sorted(paths))
    )
    unrouted = sorted(p for p in paths if _classify([p], tmp_path)["server"] != "true")
    assert not unrouted, (
        "the server suite reads these but a PR touching only them skips it — add them to "
        "infra/ci/server-suite-reads: " + ", ".join(unrouted)
    )


def test_a_runner_provisioning_pr_runs_the_job_that_checks_the_provisioner(tmp_path):
    """The two-file drift guards below (Node's pin, ffmpeg's formula) are pytest cases,
    so they only run when the server job runs. A PR whose only change is dropping a
    formula back out of infra/runner/setup.sh is exactly the change they exist to catch
    — and while setup.sh counted as client-relevant and nothing else, it ran the
    JavaScript suite over files it never opens and merged green."""
    assert _classify(["infra/runner/setup.sh"], tmp_path) == {
        "client": "false",
        "server": "true",
        "infra": "false",
    }


def test_the_infra_job_lints_every_template_and_gates_the_merge():
    job = JOBS["infra"]
    assert job["if"] == "needs.changes.outputs.infra == 'true'"
    # `ci` is the one required check; a lint the aggregate ignores gates nothing.
    assert "infra" in JOBS["ci"]["needs"]

    run = _step_running("infra", "cfn-lint")["run"]
    assert "infra/aws/*.yaml" in run
    # That glob is only as good as the naming convention it assumes.
    templates = sorted(p.name for p in (REPO / "infra" / "aws").iterdir() if p.is_file())
    assert templates, "no CloudFormation templates found to lint"
    assert all(t.endswith(".yaml") for t in templates), templates


def test_every_action_is_pinned_to_a_commit_and_something_moves_the_pin():
    """A tag is a pointer owned by someone else, and `uses:` is the first thing to run
    on a Mac holding a key that can push to this repo — before any step we wrote."""
    uses = [line.strip() for line in WORKFLOW_TEXT.splitlines() if line.strip().startswith("- uses:")]
    assert uses, "no actions in the workflow — did the syntax change?"
    for line in uses:
        ref = line.split("uses:", 1)[1].split("#", 1)[0].strip()
        _, _, version = ref.partition("@")
        assert len(version) == 40 and all(c in "0123456789abcdef" for c in version), (
            f"{ref} is pinned to a movable tag, not a commit"
        )
        assert "#" in line, f"{ref} has no trailing version comment, so nobody can read what it is"

    # A SHA nobody ever bumps is a dependency frozen at the day it was written.
    dependabot = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text())
    assert "github-actions" in {u["package-ecosystem"] for u in dependabot["updates"]}


def test_no_pip_ignore_outlives_the_floor_it_recorded():
    """Every `ignore:` entry in dependabot.yml is a floor with a precondition, and the
    file says the way to clear one is to do the migration and DELETE the entry. Two
    ways to forget. An entry whose version range the lock has already crossed is
    plainly stale — the lock holds the version the entry forbids, so the entry now only
    hides the next one. And the four packages held back for the interpreter alone
    (numpy, librosa, scipy, contourpy: each declared Requires-Python >=3.12 while the
    image ran 3.11) were released by the move to 3.12 in the same change that deletes
    them here; one of them ignored again means either the floor came back or someone
    reached for the wrong tool to hold a version."""
    dependabot = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text())
    pip = next(u for u in dependabot["updates"] if u["package-ecosystem"] == "pip")
    ignored = {e["dependency-name"]: e.get("versions", []) for e in pip.get("ignore", [])}

    lock = (REPO / "apps" / "server" / "requirements.lock.txt").read_text()
    locked = {
        m.group(1).lower(): tuple(int(x) for x in m.group(2).split("."))
        for m in re.finditer(r"^([A-Za-z0-9_.\-]+)==(\d+(?:\.\d+)*)", lock, re.M)
    }
    for name, ranges in ignored.items():
        for rng in ranges:
            m = re.fullmatch(r">=(\d+(?:\.\d+)*)", rng)
            assert m, f"{name}: {rng!r} — teach this test the range shape"
            floor = tuple(int(x) for x in m.group(1).split("."))
            have = locked.get(name.lower())
            if have is not None:
                assert have[: len(floor)] < floor, (
                    f"dependabot.yml ignores {name} {rng} but the lock already holds "
                    f"{'.'.join(map(str, have))} — the floor is gone; delete the entry"
                )

    interpreter_floor = {"numpy", "librosa", "scipy", "contourpy"}
    assert not interpreter_floor & set(ignored), (
        f"{sorted(interpreter_floor & set(ignored))} are ignored again — the interpreter no "
        "longer holds them back; pin in requirements.txt if a version must be held"
    )


def _run_node_check(version: str, tmp_path: Path) -> subprocess.CompletedProcess:
    bindir = tmp_path / version
    bindir.mkdir(parents=True, exist_ok=True)
    fake = bindir / "node"
    fake.write_text(f"#!/bin/sh\necho {version}\n")
    fake.chmod(0o755)
    return subprocess.run(
        ["bash", "-c", _step_running("client", "node --version")["run"]],
        capture_output=True,
        text=True,
        env={"PATH": f"{bindir}:{os.environ['PATH']}", "HOME": str(tmp_path)},
    )


def test_the_node_check_accepts_the_version_the_runner_is_told_to_install(tmp_path):
    """infra/runner/setup.sh installs node@22. A check that only accepts the Node it
    was written against fails every PR the day that version's keg goes away — and on
    one self-hosted runner, that is every PR."""
    assert _run_node_check("v22.14.0", tmp_path).returncode == 0

    # The host's own Node is refused: CI builds on a version we chose.
    assert _run_node_check("v26.3.0", tmp_path).returncode == 1


def test_the_node_check_refuses_a_version_below_the_declared_floor(tmp_path):
    """Node 20 was accepted with a warning while the runners moved off its keg, so
    the client job could still run vitest and the Capacitor CLI on a Node both
    declare unsupported, and package.json's `>=22.12` was a floor CI itself did not
    hold. The runners have moved; a Node below the declared floor is a refusal that
    names the move, not a warning nobody reads on a green run."""
    import json

    root = json.loads((REPO / "package.json").read_text())
    floor = int(re.match(r">=(\d+)", root["engines"]["node"]).group(1))
    below = _run_node_check(f"v{floor - 2}.19.0", tmp_path)
    assert below.returncode == 1, f"CI accepted Node {floor - 2} below the declared floor {floor}"
    assert "setup.sh" in below.stdout, below.stdout


def _node_range_admits(version: tuple[int, int], engines: str) -> bool:
    """Does an npm `engines.node` range accept `version`?

    The ranges in this lock are `||`-alternations of `^x.y.z` and `>=x.y.z`, so that
    is all this reads — any other shape fails loudly rather than being guessed at.
    The first version of the floor test took the LOWEST number in the range and
    compared against that, which is wrong for exactly the range eslint 10 ships:
    `^20.19.0 || ^22.13.0 || >=24` admits 20.19 and 22.13 but not 22.12, which sits
    in the gap between the two carets — and a declared floor of 22.12 passed."""
    for alt in engines.split("||"):
        m = re.fullmatch(r"\s*(\^|>=)(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*", alt)
        assert m, f"unrecognised engines.node clause {alt!r} in {engines!r} — teach this test the shape"
        op, major, minor = m.group(1), int(m.group(2)), int(m.group(3) or 0)
        if op == "^" and version[0] == major and version >= (major, minor):
            return True
        if op == ">=" and version >= (major, minor):
            return True
    return False


def test_the_declared_node_floor_is_one_the_toolchain_actually_supports():
    """package.json said `>=20` while the lock's vitest and @capacitor/cli declare Node
    22 floors: the number a newcomer reads is the one the test runner refuses. npm
    does not enforce engines, so nothing but this notices. The floor is derived from
    the lock — a devDependency raising its own moves this without an edit here.

    eslint joined the list with its move to 10, whose 22 line starts at 22.13 while
    the floor here said 22.12: the linter is a CI step like the other two, and a
    newcomer on the version package.json promised would have been on one the
    linter's own engines field excludes."""
    import json

    root = json.loads((REPO / "package.json").read_text())
    declared = re.fullmatch(r">=(\d+)(?:\.(\d+))?", root["engines"]["node"])
    assert declared, f"engines.node should be a plain floor, got {root['engines']['node']!r}"
    floor = (int(declared.group(1)), int(declared.group(2) or 0))

    lock = json.loads((REPO / "package-lock.json").read_text())
    for name in ("node_modules/vitest", "node_modules/@capacitor/cli", "node_modules/eslint"):
        engines = lock["packages"][name]["engines"]["node"]
        assert _node_range_admits(floor, engines), (
            f"{name} needs Node {engines}; package.json promises {floor[0]}.{floor[1]}"
        )


def test_the_engines_reader_understands_carets_and_floors():
    cases = [
        ((22, 12), "^20.19.0 || ^22.13.0 || >=24", False),  # the gap the min() check missed
        ((22, 13), "^20.19.0 || ^22.13.0 || >=24", True),
        ((20, 19), "^20.19.0 || ^22.13.0 || >=24", True),
        ((21, 0), "^20.19.0 || ^22.13.0 || >=24", False),
        ((26, 0), "^20.19.0 || ^22.13.0 || >=24", True),
        ((22, 12), "^22.12.0 || ^24.0.0 || >=26.0.0", True),
        ((22, 0), ">=22.0.0", True),
        ((21, 9), ">=22.0.0", False),
    ]
    for version, engines, admitted in cases:
        assert _node_range_admits(version, engines) is admitted, (version, engines)


def test_the_notation_library_s_native_webgl_backend_stays_stubbed():
    """opensheetmusicdisplay lists `gl` (headless-gl, a compiled WebGL binding) as an
    optional dependency for a server-side canvas backend this app never uses. Left
    alone it brought node-gyp and a prebuilt binary into the lock and ran an install
    script on every `npm ci` — on the self-hosted runner, as the account that owns
    the machine, for code the build never loads. The root package.json overrides it
    with infra/npm-stubs/gl. An OSMD bump that drops the override (or a stub that
    grows an install script) puts the native module straight back, so this reads the
    lock rather than package.json: the lock is what `npm ci` obeys."""
    import json

    lock = json.loads((REPO / "package-lock.json").read_text())["packages"]
    root = json.loads((REPO / "package.json").read_text())
    assert "gl" in root.get("overrides", {}).get("opensheetmusicdisplay", {}), (
        "package.json no longer overrides opensheetmusicdisplay's `gl`"
    )

    stub = lock.get("infra/npm-stubs/gl")
    assert stub, "the lock has no infra/npm-stubs/gl entry — the override was added without an npm install"
    assert not stub.get("hasInstallScript"), stub
    assert stub.get("license"), "the stub must declare a licence the allow-list accepts"

    resolved = [
        (path, meta) for path, meta in lock.items()
        if path.endswith("node_modules/gl")
    ]
    assert resolved, "no `gl` in the lock at all — did OSMD drop the optional dependency?"
    for path, meta in resolved:
        assert meta.get("link") and meta.get("resolved") == "infra/npm-stubs/gl", (
            f"{path} resolves to something other than the stub: {meta}"
        )
        assert "hasInstallScript" not in meta, path
    for name in ("node-gyp", "prebuild-install", "nan", "bindings"):
        assert f"node_modules/{name}" not in lock, (
            f"{name} is back in the lock — the real `gl` (or another native module) got in"
        )


def test_the_advisory_job_takes_node_from_the_runner_not_a_named_keg():
    """The gate prepended /opt/homebrew/opt/node@20/bin — the formula setup.sh had
    already replaced and Homebrew deletes once it is dead. When that directory goes
    the export is a no-op and npm is whatever the host has, the "inherited, not
    chosen" version the client job refuses on purpose."""
    run = _step_running("advisories", "audit.sh")["run"]
    assert "/opt/homebrew/opt/node@" not in run, "a keg path is a version nobody chose"
    assert "command -v" in run and "npm" in run, "the job must check npm is present"


def test_the_runner_installs_a_node_that_ci_accepts(tmp_path):
    """The pin lives in two files that no one edits together — the brew formula the
    runner installs and the version check here. Drift between them is a green tick on
    a machine CI would refuse, or a refusal of the machine we provisioned."""
    setup = (REPO / "infra" / "runner" / "setup.sh").read_text()
    formula = re.search(r'^NODE_FORMULA="node@(\d+)"', setup, re.M)
    assert formula, "infra/runner/setup.sh no longer pins a node@ formula"
    assert _run_node_check(f"v{formula.group(1)}.0.0", tmp_path).returncode == 0


def _run_ffmpeg_check(tmp_path: Path, *, present: bool) -> subprocess.CompletedProcess:
    """Run the server job's ffmpeg check against a PATH that does or doesn't have it."""
    bindir = tmp_path / ("with" if present else "without")
    bindir.mkdir(parents=True, exist_ok=True)
    if present:
        for name in ("ffmpeg", "ffprobe"):
            stub = bindir / name
            stub.write_text("#!/bin/sh\necho 'ffmpeg version 0.0-stub'\n")
            stub.chmod(0o755)
    # Only the system directories when absent — enough for bash and head, but not
    # for the host's own ffmpeg (brew's, under /opt or /usr/local), which would
    # otherwise answer for the runner this check is meant to inspect.
    path = f"{bindir}:{os.environ['PATH']}" if present else f"{bindir}:/usr/bin:/bin"
    if not present:
        assert shutil.which("ffmpeg", path=path) is None, "the harness failed to hide ffmpeg"
    return subprocess.run(
        ["bash", "-c", _step_running("server", "ffprobe")["run"]],
        capture_output=True,
        text=True,
        env={"PATH": path, "HOME": str(tmp_path)},
    )


def test_a_runner_without_ffmpeg_fails_the_job_instead_of_skipping_its_tests(tmp_path):
    """The decoder-guard tests gate themselves on `shutil.which("ffmpeg")`, so on a
    runner that lacks it they report as skipped — indistinguishable, among the several
    hundred skips this suite prints, from having run. The guard they cover is the
    sample-rate clamp that keeps a crafted container from asking ffmpeg to resample a
    take at megahertz rates, so the coverage must not be allowed to opt out silently
    the next time this Mac is rebuilt or the runner moves to a dedicated account."""
    missing = _run_ffmpeg_check(tmp_path, present=False)
    assert missing.returncode == 1, missing.stdout + missing.stderr
    assert "brew install ffmpeg" in missing.stdout, missing.stdout

    assert _run_ffmpeg_check(tmp_path, present=True).returncode == 0


def test_the_runner_installs_the_media_tools_the_server_job_demands():
    """Same two-file drift as the Node pin: the job now refuses a runner without
    ffmpeg, so the provisioner has to be the thing that puts it there — otherwise the
    assertion above wedges every server PR on the one machine that runs them."""
    setup = (REPO / "infra" / "runner" / "setup.sh").read_text()
    loop = re.search(r"^for f in ([^\n]*); do\n\s*brew list", setup, re.M)
    assert loop, "infra/runner/setup.sh no longer has a brew formula loop"

    installed = set()
    for var in re.findall(r'"\$(\w+)"', loop.group(1)):
        value = re.search(rf'^{var}="([^"]+)"', setup, re.M)
        assert value, f"{var} is installed by the loop but never assigned"
        installed.add(value.group(1).split("@")[0])  # postgresql@16 → postgresql
    assert "ffmpeg" in installed, installed


def test_the_advisory_gate_runs_on_every_pr_and_gates_the_merge():
    """A published vulnerability in something we install fails the PR — every PR, since
    an advisory arrives with no commit of ours involved. The whole npm tree (the dev
    tree is what builds the bundle, so `--omit=dev` would audit everything except
    that) and the Python lock."""
    job = JOBS["advisories"]
    assert "if" not in job, "the gate must not skip itself by changed area"
    run = _step_running("advisories", "audit.sh")["run"]
    assert "infra/ci/audit.sh" in run
    assert "advisories" in JOBS["ci"]["needs"], "the aggregate must wait on it"
    script = (REPO / "infra" / "ci" / "audit.sh").read_text()
    assert "--omit=dev" not in script
    assert "requirements.lock.txt" in script, "pip-audit must read the lock, not the floating set"
    assert "--no-deps" in script


def test_the_advisory_report_is_written_where_no_other_job_can_read_it():
    """The npm report went to a fixed name under $TMPDIR, which the runners on this host
    — one macOS user — share: two advisory jobs at once read each other's file, so a
    PR adding a package with a high advisory could be gated on a clean PR's report.
    The same trap the pytest step documents for its --basetemp."""
    script = (REPO / "infra" / "ci" / "audit.sh").read_text()
    assert "npm-audit.json" not in script, "a fixed report name is shared by every runner"
    assert re.search(r'mktemp "\$\{RUNNER_TEMP', script), "the report must be per job (mktemp under RUNNER_TEMP)"


def test_the_image_is_tagged_per_run_on_the_shared_daemon():
    """One colima daemon serves every runner, and a tag is a mutable pointer: with a
    fixed `tentacle-api:ci`, a second server PR's build re-pointed the tag between the
    first PR's build and its `docker run … pip freeze`, so the freeze diff judged the
    wrong image. The tag carries the run id, and the image is removed afterwards."""
    run = _step_running("image", "docker build")["run"]
    assert "tentacle-api:ci " not in run and "tentacle-api:ci\n" not in run, "a fixed tag is shared"
    assert "GITHUB_RUN_ID" in run and "GITHUB_RUN_ATTEMPT" in run
    assert "docker rmi" in run, "each run's image must be removed"


def test_the_pitch_bench_runs_unconditionally():
    """The bench was guarded on its own file existing, for section branches cut before
    it landed. Every long-lived branch has carried it for two months, so the guard's
    only remaining effect was to turn a rename or deletion of apps/app/eval/pitch/
    into a client job that printed a skip line and went green — the detector's accuracy
    floors unchecked until someone noticed the bench had not run in weeks. (The mic
    probe keeps its guard for now: two section branches still predate it.)"""
    step = _step_running("client", "eval/pitch/run.mjs")
    assert not step.get("continue-on-error")
    run = step["run"]
    assert "node apps/app/eval/pitch/run.mjs" in run
    assert "-f apps/app/eval/pitch/run.mjs" not in run, "the existence guard is back"
    assert "skipping" not in run.lower()
    assert (REPO / "apps" / "app" / "eval" / "pitch" / "run.mjs").is_file()


def test_every_package_the_benches_import_is_one_the_repo_asked_for():
    """The pitch bench, the mic probe and the bow-check harness bundle the app's TypeScript
    with `esbuild`, which no package.json declared: it resolved only because Vite 6
    happens to depend on it and npm happened to hoist it. The Vite major the
    dependabot ignore schedules can drop or de-hoist that, and the day it does `npm ci`
    succeeds, typecheck and vitest pass, and the accuracy gate dies on its first line
    with ERR_MODULE_NOT_FOUND. Every bare import under eval/ and scripts/ has to be a
    dependency somebody chose, in the app's package.json or the root's."""
    import json

    declared: set[str] = set()
    for manifest in (REPO / "package.json", REPO / "apps" / "app" / "package.json"):
        meta = json.loads(manifest.read_text())
        declared |= set(meta.get("dependencies", {})) | set(meta.get("devDependencies", {}))

    bare = re.compile(r'^import\s.*?\sfrom\s+"([^./][^"]*)"', re.M)
    missing: set[str] = set()
    for folder in ("eval", "scripts"):
        for path in (REPO / "apps" / "app" / folder).rglob("*"):
            if path.suffix not in (".mjs", ".ts", ".tsx") or "node_modules" in path.parts:
                continue
            for spec in bare.findall(path.read_text()):
                if spec.startswith("node:"):
                    continue
                name = "/".join(spec.split("/")[: 2 if spec.startswith("@") else 1])
                if name not in declared:
                    missing.add(f"{name} (from {path.relative_to(REPO)})")
    assert not missing, f"imported by a bench but declared by no package.json: {sorted(missing)}"


def test_the_mic_hooks_are_probed_in_a_real_browser_with_a_retry():
    """usePitch and useLiveScore are where the device-only mic defects lived; the probe
    renders them in Chromium with a fake microphone. It must run in the client job,
    fail the job when it fails twice, and never be `continue-on-error`."""
    step = _step_running("client", "eval/mic/run.mjs")
    assert not step.get("continue-on-error"), "the probe is a gate, not a report"
    assert step["run"].count("node apps/app/eval/mic/run.mjs") == 2, "exactly one retry"
    probe = (REPO / "apps" / "app" / "eval" / "mic" / "probe.tsx").read_text()
    for scenario in ('"opens"', '"deaf"', '"wedge"', '"run"'):
        assert scenario in probe, f"the probe lost the {scenario} scenario"
    assert "--use-fake-device-for-media-stream" in (REPO / "apps" / "app" / "eval" / "mic" / "run.mjs").read_text()


def test_a_pin_bump_runs_the_suite_that_checks_the_pin_against_the_stack(tmp_path):
    """infra/aws/pins/ is watched by Dependabot and checked against ecs.yaml by the
    server suite. Dependabot's #1026 bumped the pin, ran only the CloudFormation lint,
    and merged green with the two files disagreeing — the same shape as the setup.sh
    case above, one directory over."""
    assert _classify(["infra/aws/pins/cloudflared.Dockerfile"], tmp_path)["server"] == "true"


def test_the_container_image_is_built_on_server_prs_and_gates_the_merge():
    """The image used to be assembled for the first time at deploy (b3#142). Built on
    every server PR now, for production's platform, from the lock. It is held behind
    the CI_CONTAINER_RUNTIME variable until the runtime is installed on the runner —
    held is SKIPPED, and the CI summary warns on every server PR while it is — and once
    the variable is set a missing runtime fails the job with the install command."""
    job = JOBS["image"]
    assert job["if"] == "needs.changes.outputs.server == 'true' && vars.CI_CONTAINER_RUNTIME == 'ready'"
    gate = JOBS["ci"]["steps"][0]["run"]
    assert "CI_CONTAINER_RUNTIME" in gate and '"$IMAGE" = "skipped"' in gate, "a held image must be named at the merge button"
    assert JOBS["ci"]["steps"][0]["env"]["IMAGE"] == "${{ needs.image.result }}"
    run = _step_running("image", "docker build")["run"]
    assert "--platform linux/arm64" in run
    assert "requirements.lock.txt" in run and "pip" in run and "freeze" in run, "the image must install the lock"
    assert "::error::no container runtime" in run and "colima" in run
    assert "continue-on-error" not in str(job)
    assert "image" in JOBS["ci"]["needs"]


def _gate():
    import importlib.util

    spec = importlib.util.spec_from_file_location("npm_audit_gate", REPO / "infra" / "ci" / "npm_audit_gate.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(mod)
    return mod


def _report(**vulns) -> dict:
    """A minimal `npm audit --json` shape: name → (severity, [GHSA ids], fixAvailable)."""
    counts = {"info": 0, "low": 0, "moderate": 0, "high": 0, "critical": 0, "total": 0}
    out = {}
    for name, (sev, ids, fix) in vulns.items():
        counts[sev] += 1
        counts["total"] += 1
        out[name] = {
            "severity": sev,
            "fixAvailable": fix,
            "via": [{"url": f"https://github.com/advisories/{i}", "title": f"{name} does a bad thing"} for i in ids],
        }
    return {"metadata": {"vulnerabilities": counts}, "vulnerabilities": out}


def test_the_npm_gate_fails_on_high_and_names_the_fix():
    gate = _gate()
    bad, stale, _ = gate.evaluate(_report(leftpad=("high", ["GHSA-aaaa-bbbb-cccc"], True)), set())
    assert bad and "GHSA-aaaa-bbbb-cccc" in bad[0] and "npm audit fix" in bad[0]
    bad, _, _ = gate.evaluate(_report(x=("critical", ["GHSA-1"], {"name": "big", "version": "9.0.0"})), set())
    assert bad and "big@9.0.0 (semver-major)" in bad[0]
    bad, _, _ = gate.evaluate(_report(x=("high", ["GHSA-2"], False)), set())
    assert bad and "no fix yet" in bad[0]


def test_the_npm_gate_lets_moderate_through_and_honours_the_ignore_list():
    gate = _gate()
    bad, stale, counts = gate.evaluate(_report(m=("moderate", ["GHSA-m"], True)), set())
    assert bad == [] and counts["moderate"] == 1
    bad, stale, _ = gate.evaluate(_report(h=("high", ["GHSA-h"], True)), {"GHSA-h"})
    assert bad == [] and stale == []
    # An ignore that no longer matches anything is reported, not kept quietly.
    bad, stale, _ = gate.evaluate(_report(), {"GHSA-gone"})
    assert bad == [] and stale == ["GHSA-gone"]


def _module(name: str):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, REPO / "infra" / "ci" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_the_ignore_file_is_well_formed_and_every_entry_carries_a_reason_and_a_date():
    """An ignore is a decision with a shelf life. The file used to ask for "a date to
    look again" in prose and accept any string over 20 characters, so an entry written
    "no fix yet" in September would go on waving the advisory through after the fix
    shipped in October, with nothing to say the premise had lapsed. Every entry is now
    {reason, until}, and the committed file must hold no malformed or expired one."""
    import json

    data = json.loads((REPO / "infra" / "ci" / "audit-ignore.json").read_text())
    assert set(data) >= {"npm", "pip"}
    loader = _module("audit_ignore")
    for eco in ("npm", "pip"):
        got = loader.load(str(REPO / "infra" / "ci" / "audit-ignore.json"), eco)
        assert got.problems == [], got.problems
        assert got.expired == [], f"expired {eco} ignores in the committed file: {got.expired}"


def test_an_ignore_past_its_date_fails_and_a_shrug_is_not_a_reason(tmp_path):
    import datetime
    import json

    loader = _module("audit_ignore")
    path = tmp_path / "ignore.json"
    path.write_text(json.dumps({
        "npm": {
            "GHSA-old": {"reason": "the vulnerable path is never reached from this app", "until": "2026-01-01"},
            "GHSA-fresh": {"reason": "no fix has been published; the parser is not exposed", "until": "2099-01-01"},
            "GHSA-shrug": {"reason": "meh", "until": "2099-01-01"},
            "GHSA-legacy": "a bare string in the old shape, twenty-plus characters long",
            "GHSA-nodate": {"reason": "a fine reason with no date attached to it at all"},
        },
        "pip": {},
    }))
    got = loader.load(str(path), "npm", today=datetime.date(2026, 9, 14))
    assert got.ids == {"GHSA-old", "GHSA-fresh", "GHSA-shrug", "GHSA-legacy", "GHSA-nodate"}
    assert len(got.expired) == 1 and got.expired[0].startswith("GHSA-old (until 2026-01-01)")
    assert sorted(p.split(":")[0] for p in got.problems) == ["GHSA-legacy", "GHSA-nodate", "GHSA-shrug"]


def test_the_npm_gate_says_when_an_ignored_advisory_has_grown_a_fix():
    """The usual reason for an entry is "no fix yet". When npm starts reporting one the
    entry is the only thing keeping the advisory out of the failure list, so the gate
    has to say so rather than stay quiet."""
    gate = _gate()
    report = _report(
        stuck=("high", ["GHSA-stuck"], False),
        fixed=("high", ["GHSA-fixed"], True),
        major=("critical", ["GHSA-major"], {"name": "big", "version": "9.0.0"}),
    )
    ignore = {"GHSA-stuck", "GHSA-fixed", "GHSA-major"}
    bad, _, _ = gate.evaluate(report, ignore)
    assert bad == []
    assert gate.ignored_with_a_fix(report, ignore) == [
        "GHSA-fixed (fixed): npm audit fix",
        "GHSA-major (major): big@9.0.0",
    ]


def _pip_report(**deps) -> dict:
    """A minimal `pip-audit --format json` shape: name → (version, [(id, aliases, fixes)])."""
    return {
        "dependencies": [
            {"name": n, "version": v, "vulns": [
                {"id": i, "aliases": a, "fix_versions": f, "description": "…"} for i, a, f in vulns
            ]}
            for n, (v, vulns) in deps.items()
        ],
        "fixes": [],
    }


def test_the_pip_gate_applies_the_ignore_list_itself_and_reports_stale_ids():
    """pip-audit's own --ignore-vuln never says which ignores matched nothing, so an id
    left in the file after the package was bumped stayed forever — contrary to what
    audit.sh's header promised. The gate now reads pip-audit's JSON and applies the
    list, matching an id or any alias, so the pip side gets the same stale report the
    npm side had; and a dependency pip-audit could not audit fails rather than passes."""
    gate = _module("pip_audit_gate")
    report = _pip_report(
        requests=("2.25.0", [("PYSEC-2023-74", ["CVE-2023-32681", "GHSA-j8r2-6x86-q33q"], ["2.31.0"])]),
        other=("1.0", [("PYSEC-9999", [], [])]),
    )
    bad, stale, unaudited = gate.evaluate(report, set())
    assert bad == ["other==1.0 PYSEC-9999 — no fix yet", "requests==2.25.0 PYSEC-2023-74 — fixed in 2.31.0"]
    assert stale == [] and unaudited == []
    # Ignoring by alias works, and an ignore nothing matches is named.
    bad, stale, _ = gate.evaluate(report, {"GHSA-j8r2-6x86-q33q", "PYSEC-9999", "PYSEC-gone"})
    assert bad == [] and stale == ["PYSEC-gone"]
    # --strict's skipped dependency is an error, not a pass.
    report["dependencies"].append({"name": "mystery", "skip_reason": "not found on PyPI"})
    _, _, unaudited = gate.evaluate(report, set())
    assert unaudited == ["mystery: not found on PyPI"]


def _run_audit_pip(
    tmp_path: Path, canned: dict | None, stderr: str = "pip-audit stub: audited",
) -> subprocess.CompletedProcess:
    """Run audit.sh's pip branch with a stub pip-audit that writes `canned` to --output
    and `stderr` to its own stderr — or, with canned=None, stops the way the real one
    does on a fatal error: the reason on stderr, the report never written.

    The stub keeps one piece of the real tool's behaviour: under --strict, pip-audit
    exits on the first dependency it could not audit BEFORE it writes the report
    (pip_audit/_cli.py, the `if args.strict: _fatal(...)` in the audit loop). A stub
    that wrote the report regardless would let a script passing --strict look as if
    the gate had named the skipped package, when in the job it never sees a file."""
    import json

    skipped = [d["name"] for d in (canned or {}).get("dependencies", []) if d.get("skip_reason")]
    strict_exit = (
        f"case \" $* \" in *' --strict '*) echo {json.dumps(skipped[0] + ': skipped')} >&2; exit 1 ;; esac\n"
        if skipped else ""
    )
    stub = tmp_path / "pip-audit"
    stub.write_text(
        "#!/bin/bash\n"
        + strict_exit
        + "while [ $# -gt 0 ]; do if [ \"$1\" = --output ]; then out=$2; shift; fi; shift; done\n"
        f"echo {json.dumps(stderr)} >&2\n"
        + (f"cp {json.dumps(str(tmp_path / 'canned.json'))} \"$out\"\n" if canned is not None else "")
        + "exit 1\n"
    )
    stub.chmod(0o755)
    if canned is not None:
        (tmp_path / "canned.json").write_text(json.dumps(canned))
    env = dict(os.environ, PIP_AUDIT=str(stub), RUNNER_TEMP=str(tmp_path))
    return subprocess.run(
        ["bash", str(REPO / "infra" / "ci" / "audit.sh"), "pip"],
        cwd=REPO, env=env, capture_output=True, text=True,
    )


def test_audit_sh_runs_pip_audit_through_the_gate_without_its_own_ignores(tmp_path):
    script = (REPO / "infra" / "ci" / "audit.sh").read_text()
    code = "\n".join(ln for ln in script.splitlines() if not ln.lstrip().startswith("#"))
    assert "--ignore-vuln" not in code, "pip-audit's ignores hide which entries are stale"
    assert "pip_audit_gate.py" in script and "--format json" in script
    clean = _run_audit_pip(tmp_path, _pip_report(fine=("1.0", [])))
    assert clean.returncode == 0, clean.stdout + clean.stderr
    assert "no known advisories" in clean.stdout
    vuln = _run_audit_pip(tmp_path, _pip_report(requests=("2.25.0", [("PYSEC-2023-74", [], ["2.31.0"])])))
    assert vuln.returncode == 1
    assert "requests==2.25.0 PYSEC-2023-74 — fixed in 2.31.0" in vuln.stdout, vuln.stdout


def test_audit_sh_names_the_dependency_pip_audit_could_not_audit(tmp_path):
    """The gate's skipped-dependency branch was unreachable: audit.sh passed --strict,
    and pip-audit's --strict exits on the first skipped dependency BEFORE it writes the
    report, so the file was empty and the job said only "did it run at all?" — with
    pip-audit's stderr, the one place the package's name appeared, sent to /dev/null.
    Without --strict the skip is in the JSON and the gate fails on it by name; and
    when pip-audit genuinely stops short (an OSV outage), its own reason stays in the
    log for the gate's error to point at."""
    script = (REPO / "infra" / "ci" / "audit.sh").read_text()
    code = "\n".join(ln for ln in script.splitlines() if not ln.lstrip().startswith("#"))
    assert "--strict" not in code, "with --strict pip-audit exits before writing the report"
    pip_line = next(ln for ln in code.splitlines() if "requirements.lock.txt --no-deps" in ln)
    assert "2>&1" not in pip_line and "2>/dev/null" not in pip_line, pip_line

    skipped = _pip_report(fine=("1.0", []))
    skipped["dependencies"].append({"name": "mystery", "skip_reason": "not found on PyPI"})
    out = _run_audit_pip(tmp_path, skipped)
    assert out.returncode == 1
    assert "could not audit mystery: not found on PyPI" in out.stdout, out.stdout

    outage = _run_audit_pip(tmp_path, None, stderr="ERROR:pip_audit._cli:OSV is unreachable")
    assert outage.returncode == 1
    assert "no readable report" in outage.stdout, outage.stdout
    assert "OSV is unreachable" in outage.stderr, (
        "pip-audit's own reason for stopping is no longer in the job log:\n" + outage.stderr
    )


def test_audit_sh_keeps_npm_s_own_reason_when_it_writes_no_report(tmp_path):
    """The npm branch had the same shape: stderr to /dev/null, and a gate that opened
    the report with a bare json.load. An npm that never answered — the registry down,
    the wrong npm on the runner's PATH — left an empty file, the gate died with a
    traceback that read as the gate's own bug, and the only line npm printed about it
    had been discarded. The gate now says the report is missing and points at npm's
    line, which the script keeps in the job log."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    npm = bin_dir / "npm"
    npm.write_text("#!/bin/bash\necho 'npm ERR! code E503 registry unreachable' >&2\nexit 1\n")
    npm.chmod(0o755)
    env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}", RUNNER_TEMP=str(tmp_path))
    out = subprocess.run(
        ["bash", str(REPO / "infra" / "ci" / "audit.sh"), "npm"],
        cwd=REPO, env=env, capture_output=True, text=True,
    )
    assert out.returncode == 1
    assert "no readable report" in out.stdout, out.stdout + out.stderr
    assert "Traceback" not in out.stderr, out.stderr
    assert "E503 registry unreachable" in out.stderr, (
        "npm's own reason for stopping is no longer in the job log:\n" + out.stderr
    )


def _run_install_deps(
    tmp_path: Path, venv_age_days: float, *, ready: bool = True,
    lock_age_s: float | None = None, pip_body: str | None = None,
    env: dict[str, str] | None = None, venv_key: str | None = None,
) -> subprocess.CompletedProcess:
    """Run the server job's `Install deps` step against a cached venv of that age.

    The stubs stand in for `python<X.Y> -m venv`, so this exercises the reuse decision
    itself rather than downloading 35 packages to observe it. There is a stub for the
    pinned interpreter and one for the previous 3.11, each answering its own version,
    because that is the runner host after a move: the old keg is still installed, and
    the question the venv key has to answer is which one built the cache.

    The age sets both the venv's mtime and the ISO week in its cache key, because the
    step spends the staleness window in the key rather than on an mtime test — see the
    comment above the step. `ready=False` plants the half-built venv a concurrent job
    would see: `bin/pytest` present, the completion marker not yet written.
    `lock_age_s` plants another job's build lock, last touched that long ago;
    `pip_body` replaces the stub venv's pip with a script of your own. `venv_key`
    overrides the planted venv's name, for a cache built under another key scheme.
    """
    home = tmp_path / "home"
    bindir = tmp_path / "bin"
    for d in (home, bindir):
        d.mkdir(parents=True, exist_ok=True)

    for version in sorted({PYTHON_VERSION, "3.11"}):
        stub = bindir / f"python{version}"
        stub.write_text(
            "#!/bin/sh\n"
            f'if [ "$1" = "-c" ]; then echo "{version}"; exit 0; fi\n'
            'venv="$3"\n'
            'mkdir -p "$venv/bin"\n'
            'for f in python pip pytest; do\n'
            '  printf "#!/bin/sh\\nexit 0\\n" > "$venv/bin/$f"\n'
            '  chmod +x "$venv/bin/$f"\n'
            "done\n"
            'if [ -f "$HOME/pip.stub" ]; then cp "$HOME/pip.stub" "$venv/bin/pip"; chmod +x "$venv/bin/pip"; fi\n'
        )
        stub.chmod(0o755)
    if pip_body is not None:
        (home / "pip.stub").write_text("#!/bin/sh\n" + pip_body)

    server = REPO / "apps" / "server"
    # The key is `cat requirements.txt requirements.lock.txt | shasum`: both files, in
    # that order, so an edited pin without a regenerated lock still changes it.
    digest = hashlib.sha256(
        (server / "requirements.txt").read_bytes() + (server / "requirements.lock.txt").read_bytes()
    ).hexdigest()[:12]
    built = time.time() - venv_age_days * 86400
    iso = datetime.fromtimestamp(built, timezone.utc).isocalendar()
    week = f"{iso[0]}W{iso[1]:02d}"  # matches `date -u +%GW%V` in the step
    key = venv_key or f"server-{digest}-py{PYTHON_VERSION}-{week}"
    venv = home / "actions-runner" / "_venvs" / key
    (venv / "bin").mkdir(parents=True)
    (venv / "bin" / "pytest").write_text("#!/bin/sh\nexit 0\n")
    (venv / "bin" / "pytest").chmod(0o755)
    # What a PR can leave behind: `site` imports whatever is in there at every later
    # interpreter start, on every branch.
    (venv / "planted.py").write_text("# left by an earlier run\n")
    if ready:
        (venv / ".ready").write_text("")
    os.utime(venv, (built, built))
    if lock_age_s is not None:
        lock = venv.parent / f".build-{key}.lock"
        lock.mkdir()
        os.utime(lock, (time.time() - lock_age_s, time.time() - lock_age_s))

    return subprocess.run(
        ["bash", "-c", _step_running("server", "requirements.lock.txt | shasum")["run"]],
        cwd=REPO / "apps" / "server",
        capture_output=True,
        text=True,
        env={
            "PATH": f"{bindir}:{os.environ['PATH']}",
            "HOME": str(home),
            "GITHUB_ENV": str(tmp_path / "github_env"),
            **(env or {}),
        },
    )


def test_a_stale_venv_is_rebuilt_rather_than_reused_forever(tmp_path):
    """Keyed on the requirements hash alone, the cached venv was immortal: every
    branch's pytest imports that one interpreter, and its transitive versions drift
    away from anything a production image has installed. Rebuilding on a clock bounds
    both — it does not close either, see docs/self-hosted-runner.md."""
    result = _run_install_deps(tmp_path, venv_age_days=30)
    assert result.returncode == 0, result.stderr
    assert "Building a fresh venv" in result.stderr, result.stderr

    home = tmp_path / "home"
    planted = next(home.glob("actions-runner/_venvs/server-*/planted.py"), None)
    assert planted is None, "a month-old venv was reused with a PR's file still in it"


def test_a_fresh_venv_is_reused(tmp_path):
    """The other half of the trade: this runner is on home broadband, where a rebuild
    is ~15 minutes, so it must not happen every run.

    Age 0 rather than 1 day so the assertion cannot depend on which weekday CI runs:
    the key rolls on the ISO week, so a one-day-old venv is in a different week every
    Monday and the test would go red there and nowhere else."""
    result = _run_install_deps(tmp_path, venv_age_days=0)
    assert result.returncode == 0, result.stderr
    assert "Reusing venv" in result.stderr, result.stderr


def test_a_half_built_venv_is_not_mistaken_for_a_finished_one(tmp_path):
    """Several runners share this cache, so two server jobs can want the same
    not-yet-built venv at once. pip drops `bin/pytest` in partway through the install,
    so testing for that binary let the second job call the cache ready and run the
    suite against a tree still missing numpy — ImportErrors on a PR that touched
    nothing related. Readiness is the marker, written only after pip returns 0."""
    result = _run_install_deps(tmp_path, venv_age_days=0, ready=False)
    assert result.returncode == 0, result.stderr
    assert "Reusing venv" not in result.stderr, result.stderr
    assert "Building a fresh venv" in result.stderr, result.stderr


def _no_sleep(tmp_path: Path) -> None:
    """A `sleep` that fails: the wait loop runs once and the test sees the decision it
    made rather than waiting it out."""
    stub = tmp_path / "bin" / "sleep"
    stub.parent.mkdir(parents=True, exist_ok=True)
    stub.write_text("#!/bin/sh\nexit 1\n")
    stub.chmod(0o755)


def test_a_dead_builder_s_lock_is_reclaimed_but_a_live_one_s_is_honoured(tmp_path):
    """The lock used to be reclaimed at 40 minutes of AGE, inside the 60 the same job
    is given for a legitimate rebuild on home broadband — so a waiter could delete a
    live builder's tree from under its pip and then mark its own half-installed tree
    ready. Staleness now means the builder stopped heartbeating: a lock touched two
    minutes ago is someone's build and is waited on, however old the directory is; a
    lock silent for longer than the stale window belongs to a job that died and is
    taken over at once rather than after a 40-minute wait every later job repeats."""
    _no_sleep(tmp_path)
    live = _run_install_deps(tmp_path, venv_age_days=0, ready=False, lock_age_s=120)
    assert live.returncode != 0, "a live builder's lock was not waited on"
    assert "Another job is building" in live.stderr, live.stderr
    assert "Building a fresh venv" not in live.stderr

    dead = _run_install_deps(tmp_path / "second", venv_age_days=0, ready=False, lock_age_s=30 * 60)
    assert dead.returncode == 0, dead.stderr
    assert "reclaiming" in dead.stderr and "Building a fresh venv" in dead.stderr, dead.stderr


def test_the_builder_keeps_its_lock_alive_while_pip_runs(tmp_path):
    """What makes the rule above safe to lean on: a build that legitimately outlasts the
    stale window must keep refreshing its lock, or it is reclaimed mid-install exactly
    as before. The stub pip reads the lock's mtime, waits, and reads it again."""
    body = (
        'lock="$(ls -d "$HOME"/actions-runner/_venvs/.build-*.lock)"\n'
        'stat -f %m "$lock" > "$HOME/hb.start"\n'
        "sleep 3\n"
        'stat -f %m "$lock" > "$HOME/hb.end"\n'
        "exit 0\n"
    )
    result = _run_install_deps(
        tmp_path, venv_age_days=0, ready=False, pip_body=body, env={"VENV_HEARTBEAT_S": "1"}
    )
    assert result.returncode == 0, result.stderr
    home = tmp_path / "home"
    start, end = int((home / "hb.start").read_text()), int((home / "hb.end").read_text())
    assert end > start, "the lock's mtime never moved while pip was running"


def test_a_venv_built_by_the_previous_interpreter_is_not_reused(tmp_path):
    """The key was the requirements hash and the ISO week. The week the image moved from
    3.11 to 3.12, a venv the old interpreter had built that Monday — same lock, same
    week — was therefore THE venv, and every server PR tested the new lock's pins on
    an interpreter the image no longer ran: cp311 wheels where the image installs
    cp312, green on a set production would never see. The interpreter's version is in
    the key now, and it comes from the interpreter (`sys.version_info`), not from the
    name it was invoked by, so a `python3` that is secretly 3.11 does not pass either.

    The planted cache is what such a Monday leaves: a ready venv under the pre-move key
    scheme and another under the old interpreter's tag. Neither may answer."""
    server = REPO / "apps" / "server"
    digest = hashlib.sha256(
        (server / "requirements.txt").read_bytes() + (server / "requirements.lock.txt").read_bytes()
    ).hexdigest()[:12]
    iso = datetime.now(timezone.utc).isocalendar()
    week = f"{iso[0]}W{iso[1]:02d}"
    for stale_key in (f"server-{digest}-{week}", f"server-{digest}-py3.11-{week}"):
        box = tmp_path / stale_key
        result = _run_install_deps(box, venv_age_days=0, venv_key=stale_key)
        assert result.returncode == 0, result.stderr
        assert "Reusing venv" not in result.stderr, f"{stale_key} was reused: {result.stderr}"
        assert f"Building a fresh venv server-{digest} (py{PYTHON_VERSION}" in result.stderr, result.stderr
        # And the one it built is named for the interpreter that built it.
        built = box / "home" / "actions-runner" / "_venvs" / f"server-{digest}-py{PYTHON_VERSION}-{week}"
        assert (built / ".ready").exists(), sorted(p.name for p in built.parent.iterdir())


def _run_python_step(tmp_path: Path, *, installed: bool) -> subprocess.CompletedProcess:
    """Run infra/ci/python.sh against a stub `brew` whose python@<X.Y> keg does or does
    not hold the interpreter. `brew --prefix` answers for an uninstalled formula too —
    "where it is or would be" — which is exactly why the script has to test the binary."""
    bindir = tmp_path / "bin"
    keg = tmp_path / "keg" / f"python@{PYTHON_VERSION}"
    (keg / "bin").mkdir(parents=True)
    bindir.mkdir()
    (bindir / "brew").write_text(
        "#!/bin/sh\n"
        f'[ "$1" = "--prefix" ] && [ "$2" = "python@{PYTHON_VERSION}" ] && echo "{keg}" && exit 0\n'
        "exit 1\n"
    )
    (bindir / "brew").chmod(0o755)
    if installed:
        py = keg / "bin" / f"python{PYTHON_VERSION}"
        py.write_text(f"#!/bin/sh\necho 'Python {PYTHON_VERSION}.0-stub'\n")
        py.chmod(0o755)
    (tmp_path / "github_path").write_text("")
    (tmp_path / "github_env").write_text("")
    return subprocess.run(
        [str(REPO / "infra" / "ci" / "python.sh")],
        capture_output=True,
        text=True,
        env={
            "PATH": f"{bindir}:/usr/bin:/bin",
            "HOME": str(tmp_path),
            "GITHUB_PATH": str(tmp_path / "github_path"),
            "GITHUB_ENV": str(tmp_path / "github_env"),
        },
    )


def test_the_python_step_puts_the_image_s_interpreter_first_or_names_the_install(tmp_path):
    """The runner reads its .path once, at listener start, so the day the image moves
    every runner is still listening with the OLD keg first — and `command -v` of the
    new interpreter is simply false until someone re-runs setup.sh and restarts them. A
    check alone would redden every server PR until then; prepending the keg to the
    job's own PATH keeps CI on the image's interpreter in between. When the keg is
    genuinely absent the failure has to name the install, since the normal recovery is
    a person at the host, not a merge."""
    present = _run_python_step(tmp_path / "present", installed=True)
    assert present.returncode == 0, present.stdout + present.stderr
    keg_bin = tmp_path / "present" / "keg" / f"python@{PYTHON_VERSION}" / "bin"
    assert (tmp_path / "present" / "github_path").read_text().splitlines() == [str(keg_bin)]
    assert f"PYTHON=python{PYTHON_VERSION}" in (tmp_path / "present" / "github_env").read_text()

    missing = _run_python_step(tmp_path / "missing", installed=False)
    assert missing.returncode == 1, missing.stdout + missing.stderr
    assert "::error::" in missing.stdout and f"brew install python@{PYTHON_VERSION}" in missing.stdout, missing.stdout
    assert (tmp_path / "missing" / "github_path").read_text() == "", "a missing keg was still prepended"


def test_every_python_job_takes_the_interpreter_from_the_dockerfile_not_its_path():
    """Four jobs run Python (the suite, cfn-lint, the seed catalog for the image build,
    pip-audit). Each used to spell `python3.11` and trust the runner's PATH to have it;
    the version is now read from the Dockerfile by one script, run as the job's first
    Python-using step, and no job names a version of its own — a spelled version is a
    second source of truth, and the move off 3.11 is what found the copies."""
    assert not re.search(r"python3\.\d+", WORKFLOW_TEXT), (
        "ci.yml spells an interpreter version; infra/ci/python.sh reads it from the Dockerfile"
    )
    for job, uses_python in (
        ("server", "venv.sh"), ("infra", "venv.sh"), ("image", "$PYTHON"), ("advisories", "venv.sh"),
    ):
        steps = JOBS[job]["steps"]
        setup = [i for i, s in enumerate(steps) if s.get("run", "").strip().endswith("infra/ci/python.sh")]
        assert len(setup) == 1, f"the {job} job does not run infra/ci/python.sh exactly once"
        first_use = next(i for i, s in enumerate(steps) if uses_python in s.get("run", ""))
        assert setup[0] < first_use, f"the {job} job uses Python before putting the pinned one on PATH"
    # Jobs with no Python do not pay for the step.
    for job in ("changes", "client", "ci"):
        assert not any("python.sh" in s.get("run", "") for s in JOBS[job]["steps"]), job


def test_the_runner_installs_the_python_the_image_runs():
    """Same two-file drift as the Node pin, with a worse failure: a runner provisioned
    with the previous interpreter keeps every server PR red the day the image moves
    (or, before python.sh, kept them green on the wrong interpreter). setup.sh reads
    the version through the same script CI does — this executes its assignment line
    as shipped, with $0 set to the script's real path, and checks the tool loop asks
    for that interpreter by name."""
    setup_path = REPO / "infra" / "runner" / "setup.sh"
    setup = setup_path.read_text()
    line = re.search(r"^PY_FORMULA=.*$", setup, re.M)
    assert line, "infra/runner/setup.sh no longer assigns PY_FORMULA"
    formula = subprocess.run(
        ["bash", "-c", line.group(0) + '; printf %s "$PY_FORMULA"', str(setup_path)],
        capture_output=True, text=True, check=True,
    ).stdout
    assert formula == f"python@{PYTHON_VERSION}", formula

    loop = re.search(r"^\s*for t in ([^\n]*); do\n\s*PATH=\"\$newpath\" command -v", setup, re.M)
    assert loop, "setup.sh no longer checks the runner PATH resolves its tools"
    tools = subprocess.run(
        ["bash", "-c", f'PY_FORMULA="{formula}"; for t in {loop.group(1)}; do echo "$t"; done'],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    assert f"python{PYTHON_VERSION}" in tools, tools
    assert not any(re.fullmatch(r"python3\.\d+", t) and t != f"python{PYTHON_VERSION}" for t in tools), tools


def test_every_ci_venv_goes_through_the_one_script():
    """The lock and the readiness marker were written for the server venv and copied by
    hand to the tool venvs without either — so two first-runs after a version bump
    deleted each other's tree, and the pip-audit venv, never re-keyed, was a permanent
    write target for whatever a PR's tests left in it: the interpreter that says "no
    known advisories", importable by every later run. One script, three callers, and
    no `rm -rf "$VENV"` outside it."""
    for job, needle in (("server", "requirements.lock.txt"), ("infra", "cfn-lint"), ("advisories", "pip-audit")):
        run = _step_running(job, needle)["run"]
        assert "infra/ci/venv.sh" in run, f"the {job} job builds its venv by hand"
        assert 'rm -rf "$VENV"' not in run, f"the {job} job still deletes a venv in place"
        assert not re.search(r"python[\d.]* -m venv", run), f"the {job} job still creates a venv by hand"
    script = (REPO / "infra" / "ci" / "venv.sh").read_text()
    assert 'touch "$READY"' in script and "mkdir \"$LOCK\"" in script
    assert "%GW%V" in script, "the weekly key is what retires a venv without deleting it in place"


def test_a_refresh_of_a_registered_runner_needs_no_token():
    """The routine re-run — the interpreter moved, rewrite the runners' PATH and restart
    them — registers nothing, so the token it used to demand only ever got a dummy
    (the runbook literally said `unused-token`). `--refresh` is that run by name. This
    executes the script's argument block and its token check as shipped: `--refresh`
    passes the check with no token; a bare run without one still dies naming both
    forms; a token run keeps its token."""
    setup = (REPO / "infra" / "runner" / "setup.sh").read_text()
    args = re.search(r'^REFRESH=""\n(?:.*\n)*?RUNNER_NAME="\$\{2:-tentacle-mac\}"\n', setup, re.M)
    assert args, "setup.sh no longer parses --refresh in the token's place"
    check = re.search(r'^\[ -n "\$TOKEN" \] \|\| \[ -n "\$REFRESH" \][^\n]*\n[^\n]*\n', setup, re.M)
    assert check, "setup.sh no longer lets --refresh past the token check"
    block = 'die() { echo "error: $*" >&2; exit 1; }\n' + args.group(0) + check.group(0)

    def run(*argv):
        return subprocess.run(
            ["bash", "-c", block + 'printf "%s|%s|%s" "$REFRESH" "$TOKEN" "$RUNNER_NAME"', "setup.sh", *argv],
            capture_output=True, text=True,
        )

    r = run("--refresh", "tentacle-mac-2")
    assert r.returncode == 0 and r.stdout == "1||tentacle-mac-2", (r.stdout, r.stderr)
    r = run("ghs_realtoken", "tentacle-mac-3")
    assert r.returncode == 0 and r.stdout == "|ghs_realtoken|tentacle-mac-3", (r.stdout, r.stderr)
    r = run()
    assert r.returncode == 1 and "--refresh" in r.stderr and "registration-token" in r.stderr, r.stderr
