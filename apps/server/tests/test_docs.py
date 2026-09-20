"""The runbooks, checked against the code they describe.

A document that is confidently wrong costs more than a missing one. Each assertion here
stands for a way a reader was sent somewhere the tree could not take them: at a local
server the client never talked to, past a feature gate no page mentioned, through half a
deploy queue because a sentence counted it, or into a build pointed at a deprecated mount.
None of that shows up in a build, a typecheck or any other test — prose is the one part of
this repo nothing else reads — so these tests derive the fact from the source and then
require the document to agree with it.

Deliberately stdlib-only and free of any app import: they must keep working even when the
thing they describe cannot be started.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def _is_ignored(rel: str) -> bool:
    """Whether .gitignore refuses this path. check-ignore evaluates patterns, not the
    index, so it answers for a file that does not exist yet — which is the case we care
    about: the key someone is about to drop into the tree."""
    return subprocess.run(
        ["git", "check-ignore", "-q", rel], cwd=ROOT, capture_output=True
    ).returncode == 0


def _tracked() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout
    return [line for line in out.splitlines() if line]


# ── The client's default server ───────────────────────────────────────────────


def test_readme_does_not_promise_a_local_server_by_default():
    """README used to say the client talks to localhost:8000 unless told otherwise. It
    does not, and there is no dev proxy either, so a contributor running ./run.sh beside
    npm run dev sent their sign-ups, recordings and analytics to production while their
    own uvicorn logged nothing, then debugged the wrong process."""
    client = read("apps/app/src/api/client.ts")
    m = re.search(r"const DEFAULT_BASE_URL\b.*?\"(https://[^\"]+)\"", client, re.S)
    assert m, "client.ts no longer declares a literal default base URL — update this test"
    default = m.group(1)

    readme = read("README.md")
    assert default in readme, f"README never names the real default, {default}"
    stale = re.search(r"localhost:8000[^.]{0,80}by default", readme)
    assert stale is None, f"README still calls the local server the default: {stale.group(0)!r}"


def test_every_documented_api_base_url_carries_the_version_prefix():
    """The client appends only the route to VITE_API_BASE_URL, so a value without /v1
    points a whole build at the un-versioned mount the server keeps for one deprecation
    cycle. A shipped binary cannot be re-pointed without a store update."""
    offenders = []
    for rel in _tracked():
        if not (rel.endswith(".md") or Path(rel).name.startswith(".env")):
            continue
        for m in re.finditer(r"VITE_API_BASE_URL=(\S+)", read(rel)):
            value = m.group(1).strip("`\"'")
            if value and not value.endswith("/v1"):
                offenders.append(f"{rel}: {value}")
    assert not offenders, "API base URLs documented without the /v1 suffix: " + "; ".join(offenders)


# ── Lessons: the gate that keeps the paid feature off ─────────────────────────


def test_lessons_setup_names_the_gate_that_keeps_the_feature_off():
    """Following LESSONS_SETUP end to end used to leave Lessons off: the keys are not the
    cost gate, TENTACLE_LESSONS_ENABLED is, and the document never mentioned it — nor did
    its troubleshooting list, which only covered missing keys and SDKs."""
    api_src = read("apps/server/app/lessons/api.py")
    gate_vars = sorted(set(re.findall(r"TENTACLE_LESSONS_[A-Z_]+", api_src)))
    assert gate_vars, "app/lessons/api.py no longer gates on a TENTACLE_LESSONS_* var"

    doc = read("apps/server/LESSONS_SETUP.md")
    missing = [v for v in gate_vars if v not in doc]
    assert not missing, f"LESSONS_SETUP.md never mentions {missing}"


def test_lessons_setup_verifies_against_the_endpoint_that_answers_the_gate():
    """A 401 from POST /lessons/process is returned whether Lessons is on or off, so it
    was never a success signal. GET /lessons/enabled is the one that answers."""
    api_src = read("apps/server/app/lessons/api.py")
    assert '@router.get("/enabled")' in api_src, "the honest probe moved — update this test"
    assert "/lessons/enabled" in read("apps/server/LESSONS_SETUP.md")


def test_lessons_setup_does_not_still_call_the_job_store_in_memory():
    """The store moved to Postgres; the single-worker advice survived with its retired
    reason attached, which makes the real reason (per-process throttles) invisible."""
    assert "The store is Postgres" in read("apps/server/app/lessons/jobs.py")
    doc = read("apps/server/LESSONS_SETUP.md")
    assert re.search(r"jobs are tracked in memory", doc, re.I) is None


# ── The deploy queue ──────────────────────────────────────────────────────────

_NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
}


def test_pending_deploys_never_states_a_count_the_checkboxes_contradict():
    """The Dark section is appended to at PR time, between re-derivations, so a sentence
    counting it goes stale on the next merge — and a deployer who believes it ships the
    top of the list and leaves the rest dark, security fixes included."""
    doc = read("apps/server/PENDING_DEPLOYS.md")
    start = doc.index("### Dark")
    end = doc.index("\n### ", start + 1)
    dark = doc[start:end]

    open_items = len(re.findall(r"^- \[ \]", dark, re.M))
    assert open_items, "no unchecked items in the Dark section — has its shape changed?"

    for m in re.finditer(r"\bthese\s+([a-z]+|\d+)\s+are\b", dark):
        token = m.group(1)
        claimed = int(token) if token.isdigit() else _NUMBER_WORDS.get(token)
        if claimed is None:
            continue
        assert claimed == open_items, (
            f"the Dark section claims {claimed} items but holds {open_items} unchecked "
            "boxes — drop the count rather than re-deriving it"
        )


def _queue_bullets(doc: str) -> list[str]:
    """Each `- ` bullet of PENDING_DEPLOYS.md with its continuation lines, at any indent."""
    bullets: list[str] = []
    for line in doc.splitlines():
        if re.match(r"\s*- ", line):
            bullets.append(line)
        elif bullets and line.strip():
            bullets[-1] += "\n" + line
    return bullets


def test_every_tentacle_db_stack_bullet_names_the_public_access_it_applies():
    """One bullet called the tentacle-db update "output-only; nothing about the database
    changes" while the same template had grown a PubliclyAccessible parameter defaulting
    to false — and `aws cloudformation deploy` applies a new parameter's default. Run as
    written, the "inert" step flipped the instance private and took away the desk psql
    every other item in the queue is carried out with. As long as the template carries
    that parameter, a bullet telling someone to deploy it has to name the value."""
    param = re.search(r"PubliclyAccessible:\s*\n\s*Type: String\s*\n\s*Default: '(\w+)'",
                      read("infra/aws/db.yaml"))
    assert param, "db.yaml no longer parameterises PubliclyAccessible — retire this test"
    bullets = [b for b in _queue_bullets(read("apps/server/PENDING_DEPLOYS.md"))
               if "STACK `tentacle-db`" in b]
    assert bullets, "no queue bullet deploys tentacle-db any more — retire this test"
    for bullet in bullets:
        assert "PubliclyAccessible=" in bullet, (
            "a tentacle-db stack bullet does not say what PubliclyAccessible it applies:\n"
            + bullet
        )
        assert "nothing about the database changes" not in bullet.lower()


def test_a_log_export_no_template_can_bound_gets_its_retention_from_the_queue():
    """Both database templates ship the Postgres log to CloudWatch so a guessing run
    against the master user leaves a trace. RDS creates that group itself, named after a
    cluster id CloudFormation generates, with no retention — the FATAL lines carrying an
    attempted user and source address would sit there for ever, the one unbounded log in
    the account. The template cannot declare the group (an explicit cluster id replaces a
    live cluster; a group named after the cluster cannot precede it), so the retention is
    a hand step. As long as a template enables the export without owning the group, the
    queue bullet that deploys it has to send the deployer to set the retention, and the
    template has to say where that step lives."""
    exporting = []
    for rel in ("infra/aws/db.yaml", "infra/aws/db-analytics.yaml"):
        template = read(rel)
        if "EnableCloudwatchLogsExports" not in template:
            continue
        if "AWS::Logs::LogGroup" in template:
            continue
        exporting.append(rel)
        assert "put-retention-policy" in template, (
            f"{rel} enables the Postgres log export and declares no log group, but never "
            f"says how the group's retention gets set"
        )
    assert exporting, "every DB template now owns its log group — retire this test"
    bullets = [b for b in _queue_bullets(read("apps/server/PENDING_DEPLOYS.md"))
               if "EnableCloudwatchLogsExports" in b]
    assert bullets, "no queue bullet deploys the log export any more — retire this test"
    for bullet in bullets:
        assert "put-retention-policy" in bullet and "retention-in-days" in bullet, (
            "a bullet deploys the Postgres log export without the retention step that "
            "keeps the group from growing for ever:\n" + bullet
        )


def test_a_migration_entry_never_tells_the_deployer_there_is_nothing_to_apply():
    """The 0014 entry was headed "MIGRATION 0014_provider_objects.sql + IMAGE" and its
    body said "no migration to apply" — the table is also built by init_db on first
    connect, so the author saw nothing to do. The file itself says the opposite: boot
    swallows a failed CREATE into a per-request retry, and a 0014 nobody ran leaves
    `migrate status` listing it pending at every later deploy, where the next person
    either re-investigates or stamps it. A bullet that names a migration in its title
    has to send the deployer to `migrate up`, and may not say there is nothing to run."""
    bullets = [b for b in _queue_bullets(read("apps/server/PENDING_DEPLOYS.md"))
               if re.match(r"\s*- \[[ x]\] \*\*[^*]*MIGRATION `\d{4}_", b)]
    assert bullets, "no queue bullet is headed MIGRATION any more — retire this test"
    for bullet in bullets:
        title = bullet.splitlines()[0]
        assert "no migration to apply" not in bullet.lower(), (
            f"headed MIGRATION but tells the deployer there is nothing to apply: {title}"
        )
        assert re.search(r"\b[Rr]un (it|`?migrate)", bullet), (
            f"headed MIGRATION but never says to run it: {title}"
        )


def test_pending_deploys_keeps_every_open_item_above_the_shipped_header():
    """The Shipped header says "nothing to do" and the deployer works top to bottom, so
    it is where they stop reading. New entries are appended at PR time, and the natural
    place to append is the end of the file — which is inside Shipped. Twenty dark
    entries (a consent-authorization gate, the closed open reads, the erasure of the
    identity provider's record) sat there for a week under a header that called them
    live. An unticked box has no business below that header, and a ticked one has none
    under Dark, where "ticked" cannot mean deployed."""
    doc = read("apps/server/PENDING_DEPLOYS.md")
    shipped_at = doc.index("### Shipped")
    end = doc.index("\n## ", shipped_at)
    shipped = doc[shipped_at:end]
    stray = re.findall(r"^- \[ \] \*\*(.*?)\*\*", shipped, re.M)
    assert not stray, (
        "unticked entries filed under Shipped — move them under Dark: "
        + "; ".join(stray)
    )

    dark_at = doc.index("### Dark")
    dark = doc[dark_at:doc.index("\n### ", dark_at + 1)]
    ticked = re.findall(r"^- \[x\] \*\*(.*?)\*\*", dark, re.M)
    for title in ticked:
        assert "NO DEPLOY NEEDED" in title, (
            f"a ticked entry under Dark reads as deployed but nothing here can be: {title}"
        )


# ── Native state a fresh clone has to rebuild ─────────────────────────────────

SPM_LOCKFILE = (
    "apps/app/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
)


def test_claude_md_accounts_for_the_spm_lockfile_a_sync_rewrites():
    """CLAUDE.md's list of regenerated native paths reads as complete, and every path on
    it is ignored — but cap sync also rewrites Package.resolved, which is tracked. It
    therefore DOES show up to commit, and a routine `git add -A` sweeps one machine's
    resolved pins into a feature commit."""
    if SPM_LOCKFILE not in _tracked() or _is_ignored(SPM_LOCKFILE):
        pytest.skip("Package.resolved is no longer both tracked and un-ignored")
    assert "Package.resolved" in read("CLAUDE.md"), (
        "CLAUDE.md's native-churn section does not mention Package.resolved, which cap "
        "sync rewrites and which is tracked"
    )


def test_the_paths_claude_md_calls_git_ignored_really_are():
    text = read("CLAUDE.md")
    start = text.index("regenerated paths are\n**git-ignored**")
    para = text[start : text.index("\n\n", start)]
    listed = [p for p in re.findall(r"`([^`]+)`", para) if p.startswith(("ios/", "android/"))]
    assert len(listed) >= 5, "the git-ignored-paths paragraph changed shape — update this test"
    for rel in listed:
        assert _is_ignored(f"apps/app/{rel}"), f"CLAUDE.md calls {rel} git-ignored; it is not"


def test_every_documented_cap_sync_reapplies_what_the_sync_drops():
    """cap sync regenerates project.pbxproj and drops the two build settings that compile
    the Deep skin's alternate icon in, and the Resources entry that puts the translated
    permission prompts in the bundle. Missing either re-apply fails silently — the build
    succeeds, setAlternateIconName just never moves the home-screen icon, the microphone
    alert just comes up in English — so a recipe that omits one is indistinguishable from
    one that works. A recipe that spells the scripts by hand has to spell both; the npm
    scripts run both. Every tracked Markdown file is read, not a named few: the skill
    an agent loads to run the app lives under .claude/ and carried the bare recipe for
    as long as this list was three hand-picked paths."""
    fences = re.compile(r"```(?:bash|sh)?\n(.*?)```", re.S)
    recipes = [rel for rel in _tracked() if rel.endswith(".md") and "cap sync ios" in read(rel)]
    assert {"README.md", "CLAUDE.md", ".claude/skills/ios-run/SKILL.md"} <= set(recipes), recipes
    for rel in recipes:
        for block in fences.findall(read(rel)):
            if "cap sync ios" not in block:
                continue
            if "npm run ios" in block or "npm run sync" in block:
                continue
            for script in ("ios-alternate-icons", "ios-localized-plist"):
                assert script in block, (
                    f"{rel} has a cap-sync recipe that never re-applies {script}:\n{block}"
                )
    # The same recipe also lives in source comments — the Capacitor config's header, the
    # Google sign-in setup steps — and in the device-deploy script itself, none of which
    # a Markdown scan reads. A line that *starts* with `npx cap sync` (after a comment
    # leader) is a step someone is meant to type, not prose about the sync, and the
    # file it sits in has to carry the rest of the recipe.
    step = re.compile(r"^\s*(?:#|\*|//)?\s*npx cap sync\b", re.M)
    sources = [
        rel for rel in _tracked()
        if rel.endswith((".ts", ".tsx", ".mjs", ".sh", ".swift")) and step.search(read(rel))
    ]
    assert "apps/app/scripts/deploy-device.sh" in sources, sources
    for rel in sources:
        text = read(rel)
        if "npm run sync" in text or "npm run ios" in text:
            continue
        for script in ("ios-alternate-icons", "ios-localized-plist"):
            assert script in text, f"{rel} has a cap-sync recipe that never re-applies {script}"
    scripts = read("apps/app/package.json")
    for name in ("\"sync\":", "\"ios\":"):
        line = next(l for l in scripts.splitlines() if l.strip().startswith(name))
        assert "ios-alternate-icons" in line and "ios-localized-plist" in line, (
            f"package.json's {name} script no longer runs both post-sync patches: {line.strip()}"
        )


def test_the_fresh_clone_docs_point_at_the_per_clone_xcode_targets():
    """The Share Extension and TentacleWidget targets live only in the git-ignored Xcode
    project, and cap sync does not recreate targets. A clone that skips them builds and
    runs — the two features are simply absent, with nothing to lead from the symptom to
    the procedure."""
    for rel in ("README.md", "CLAUDE.md"):
        assert "ShareExtension/SETUP.md" in read(rel), f"{rel} never names the setup procedure"
    setup = read("apps/app/ios/App/ShareExtension/SETUP.md")
    assert "Widget Extension" in setup, "SETUP.md still covers only the share target"


def test_readme_names_the_server_prerequisites_that_are_not_optional():
    """Neither prerequisite was written down anywhere. Without ffmpeg every take recorded
    on iOS comes back from /analyze as "couldn't read that recording"; on the wrong
    interpreter the wheels-only pins fall back to a source build and fail as a compiler error
    deep inside a native package."""
    m = re.search(r"^FROM python:(\d+\.\d+)", read("apps/server/Dockerfile"), re.M)
    assert m, "the image no longer pins a python version — update this test"
    readme = read("README.md")
    assert f"Python {m.group(1)}" in readme, f"README never asks for Python {m.group(1)}"

    assert 'shutil.which("ffmpeg")' in read("apps/server/app/scoring/audio_pipeline.py")
    assert "ffmpeg" in readme, "README never names ffmpeg, which the decode path requires"

    # Node: the version CI accepts without a warning is the one the README asks for.
    # It said Node 20 for months after CI began warning on it and setup.sh moved on.
    node = re.search(r'^NODE_FORMULA="node@(\d+)"', read("infra/runner/setup.sh"), re.M)
    assert node, "infra/runner/setup.sh no longer pins a node@ formula — update this test"
    assert f"Node {node.group(1)}" in readme, f"README never asks for Node {node.group(1)}"

    # Postgres: every DB-backed route resolves its DSN through db_pg and waits out the
    # pool timeout when nothing answers, and the word did not appear in the README.
    assert "resolve_dsn" in read("apps/server/app/db_pg.py")
    assert re.search(r"PostgreSQL", readme), "README never names PostgreSQL as a prerequisite"
    assert "DATABASE_URL" in readme, "README never says where the database URL goes"


def _env_table_rows(doc: str) -> list[tuple[str, str]]:
    """(vars cell, where-set cell) for every row of DEPLOY.md's first environment table
    — the one headed "Where set", which is the column that makes a claim about the stack."""
    section = doc.split("## Environment", 1)[1].split("\n## ", 1)[0]
    rows = []
    for line in section.splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) == 3 and cells[0].startswith("`"):
            rows.append((cells[0], cells[2]))
    return rows


def test_deploy_md_only_claims_an_ssm_path_the_task_definition_reads():
    """The table's "Where set" column named an SSM path for the moderation token and the
    Firebase service account in exactly the form it uses for DATABASE_URL, which the
    stack does inject. Neither was in ecs.yaml's Secrets. An operator following the
    Firebase section wrote the key to SSM, rolled the image, and deletion kept logging
    the identity it left behind — the runbook read as done. A variable reaches the
    container only through a Secrets entry, so every row that names a path must have one."""
    ecs = read("infra/aws/ecs.yaml")
    rows = _env_table_rows(read("apps/server/DEPLOY.md"))
    assert rows, "DEPLOY.md's environment table moved — update _env_table_rows"
    claimed = [(v, w) for v, w in rows if "SSM" in w]
    assert claimed, "no row claims an SSM path any more — update this test"
    for vars_cell, where in claimed:
        for path in re.findall(r"`(/tentacle/[a-z0-9-]+)`", where):
            assert f"parameter{path}'" in ecs or f"Default: {path}" in ecs, (
                f"DEPLOY.md says a variable is set from SSM {path}, but ecs.yaml never "
                f"reads that parameter — mark the row 'not wired' or add the Secrets entry "
                f"and the ARN to read-tentacle-secrets"
            )
        for var in re.findall(r"`([A-Z][A-Z0-9_]+)`", vars_cell):
            assert f"- Name: {var}\n" in ecs, (
                f"DEPLOY.md's environment table says {var} is injected from SSM, but the "
                f"task definition in ecs.yaml has no `Name: {var}` entry — the container "
                f"never sees it, however carefully the parameter was written"
            )


_ENV_NAME = r"(?:TENTACLE_[A-Z0-9_]+|[A-Z]+_API_KEY|DATABASE_URL|AWS_REGION)"


def _env_reads() -> dict[str, str | None]:
    """Every environment variable app/ reads, with its literal default when the read
    spells one — ``os.environ.get("NAME", "8")`` gives ``"8"``, a computed default such
    as ``str(64 << 20)`` gives None, so does a bare read. Derived from the source rather
    than from a list here, because a list here would be the same claim DEPLOY.md makes
    and drift the same way."""
    reads: dict[str, str | None] = {}
    for src in sorted((ROOT / "apps/server/app").rglob("*.py")):
        if "test" in src.name:
            continue
        text = src.read_text(encoding="utf-8")
        for name in re.findall(rf'"({_ENV_NAME})"', text):
            reads.setdefault(name, None)
        for name, default in re.findall(
            rf'os\.environ\.get\(\s*"({_ENV_NAME})",\s*"([^"]+)"\s*\)', text
        ):
            reads[name] = default
    return reads


def _tuning_table_defaults(doc: str) -> dict[str, str]:
    """Variable → the Default cell of its row in DEPLOY.md's second environment table.
    A row may name several variables (``A / B``) and give their defaults in the same
    order (``20 / 3600``); the cell is kept whole and the test asks whether the literal
    appears in it, which is the honest check for a cell like ``2 GB``."""
    section = doc.split("### Everything else the server reads", 1)[1].split("\n## ", 1)[0]
    out: dict[str, str] = {}
    for line in section.splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) == 3 and cells[0].startswith("`"):
            for var in re.findall(r"`([A-Z][A-Z0-9_]+)`", cells[0]):
                out[var] = cells[2]
    return out


def test_deploy_md_names_every_variable_the_server_reads_with_the_default_the_code_has():
    """The environment section calls itself what a deployment must decide plus every knob
    the server reads. It was neither: the SMTP relay without which a classic sign-up can
    never finish, the Lessons and feed cost gates, the Claude key and the analysis pool
    size were absent, and three defaults were wrong — sign-in lockout at 10 where the
    code says 8, sign-ups at 10 where the code says 20, and a pitch engine offered as
    `crepe`/pYIN two dropped engines after the code mapped every unknown value to YIN. An
    operator standing up a second environment from this page, its stated purpose, got
    sign-ups that never completed and a detector setting that silently did nothing.
    Every name app/ reads must appear in full — no `_SUFFIX` shorthand, which is what let
    a row look complete while naming nothing greppable — and where the read spells a
    literal default, the tuning table's Default cell must carry that literal."""
    doc = read("apps/server/DEPLOY.md")
    reads = _env_reads()
    assert len(reads) > 80, "the env-read scan found too few names — its regex broke"
    # Folder-backed library sources are read through one templated name.
    documented = set(re.findall(r"`([A-Z][A-Z0-9_]+)`", doc))
    missing = sorted(
        name for name in reads
        if name not in documented and not name.startswith("TENTACLE_LIB_")
    )
    assert not missing, (
        f"app/ reads {missing} but DEPLOY.md never names them — add a row to the "
        f"must-decide table if a deployment has to choose, else to the tuning table"
    )
    defaults = _tuning_table_defaults(doc)
    wrong = []
    for name, default in reads.items():
        if not default or name not in defaults:
            continue
        cell = defaults[name]
        if not re.search(rf"(?<![0-9A-Za-z.]){re.escape(default)}(?![0-9A-Za-z.])", cell):
            wrong.append(f"{name}: code default {default!r}, DEPLOY.md says {cell!r}")
    assert not wrong, "\n".join(wrong)


def test_the_cut_over_runbook_never_puts_the_app_password_in_statement_text():
    """Step 2 used to be `CREATE ROLE tentacle_app LOGIN PASSWORD '$APP_PW'`. Postgres
    logs the full text of any statement that errors, db.yaml exports that log to
    CloudWatch with no retention, and a bare CREATE ROLE errors on its second run —
    which the runbook's "every step is reversible" framing invites. The password the
    whole exercise exists to protect was one retry away from a log group. The role is
    created guarded and given a SCRAM verifier instead; a verifier in a log is not a
    password. The block also mixes two working directories unless every path is
    root-relative, and the ecs update is rejected until the stack has been told the
    parameters it never had."""
    doc = read("apps/server/DEPLOY.md")
    block = doc.split("### Restricted database role", 1)[1].split("\n## ", 1)[0]
    assert not re.search(r"PASSWORD\s+'\$", block), "a shell variable is spliced into PASSWORD"
    assert not re.search(r"CREATE ROLE \w+ LOGIN PASSWORD", block)
    assert "scram-sha-256" in block and "pg_roles" in block
    assert "-f apps/server/ops/app_role.sql" in block, "the psql path must be root-relative"
    assert not re.search(r"-f ops/app_role\.sql", block)
    step4 = block.split("# 4.", 1)[1].split("# 5.", 1)[0]
    for param in ("DatabaseUrlParameter=", "DbStackName=", "AnalyticsDbSecurityGroupId="):
        assert param in step4, f"step 4 must name {param}"


# ── Credential material ───────────────────────────────────────────────────────

# One representative name per shape a runbook can put on disk. Both DEPLOY.md steps hand
# you a file that the provider issues exactly once, and both are read by an env var that
# takes a PATH, so the tempting place to park one while testing is the working tree.
CREDENTIAL_SHAPES = (
    "AuthKey_ABC1234567.p8",
    "apps/server/AuthKey_ABC1234567.p8",
    "apps/server/tentacle-fb1c4-firebase-adminsdk-x1y2z.json",
    "apps/server/my-service-account.json",
    # The same key generated from the Google Cloud IAM console instead — where the
    # runbook sends you to grant the role — downloads as `<project-id>-<12 hex>.json`.
    "apps/server/tentacle-fb1c4-0123456789ab.json",
    "apps/server/service_account.json",
    "apps/server/serviceAccount.json",
    "apps/server/credentials.json",
    "apps/server/tunnel-credentials.json",
    "apps/server/apns.pem",
    "apps/server/apns.key",
    "apps/server/.env.prod",
    # The name Vite teaches two directories over (apps/app/.env.production is tracked
    # public config); an unanchored negation for that file re-admitted this one.
    "apps/server/.env.production",
    "infra/.env.production",
    "apps/server/.envrc",
    "apps/app/.envrc",
    "apps/app/dev.mobileprovision",
    "release.keystore",
    "release.jks",
    "cert.p12",
    "cert.pfx",
)

# The three that are tracked on purpose and must survive the block above.
DELIBERATELY_TRACKED_ENV = (
    "apps/app/.env.example",
    "apps/app/.env.production",
    "apps/server/.env.example",
)


def test_credential_shaped_files_cannot_be_committed():
    missed = [name for name in CREDENTIAL_SHAPES if not _is_ignored(name)]
    assert not missed, f".gitignore would let these be committed: {missed}"


def test_the_env_files_that_are_tracked_on_purpose_still_are():
    swallowed = [name for name in DELIBERATELY_TRACKED_ENV if _is_ignored(name)]
    assert not swallowed, f"the credential block swallowed tracked files: {swallowed}"


def test_the_image_build_context_refuses_the_same_shapes():
    """apps/server is COPY . . into the image that is pushed to ECR, so a key left here
    rides into production even if git never sees it.

    The `**/` prefix is the load-bearing part and not decoration: .dockerignore matches
    each pattern against the whole context-relative path with Go's filepath.Match, where
    `**` is the only construct that crosses a `/`. A bare `*.pem` therefore covers the
    context ROOT only, and a key dropped in a subdirectory — the likelier accident, and
    one git never reports because it is ignored — ships. test_deploy_artifacts.py runs
    those semantics over real paths; this list is the shapes that must be in there.
    """
    patterns = {line.strip() for line in read("apps/server/.dockerignore").splitlines()}
    for pattern in (
        "*.pem",
        "*.p8",
        "*.key",
        "AuthKey_*",
        "*-adminsdk-*.json",
        "*service_account*.json",
        "*serviceAccount*.json",
        "credentials.json",
        "*-credentials.json",
        ".env.*",
        ".envrc",
    ):
        assert f"**/{pattern}" in patterns, f".dockerignore does not exclude **/{pattern}"


# ── Endpoints that no longer exist ────────────────────────────────────────────

# What a reader would size work, budget a rate limit or pick a branch from. Plain words
# like "compare the sha" are not the problem; these five shapes are.
COMPARE_CLAIM = re.compile(
    r"(?i)(/compare\b|\bcompare/|audio[- ]to[- ]audio compar|audio comparison"
    r"|pro-recording\s+\*{0,2}compare)"
)
REMOVAL_MARKER = re.compile(r"(?i)\b(parked|removed|gone)\b")


def test_architecture_describes_the_pitch_engine_and_analysis_bound_that_exist():
    """ARCHITECTURE.md calls itself the source of truth "as it is today", and two of its
    claims outlived the code: it named `pitchfinder` — the GPL dependency the client
    replaced with its own YIN — as the octave veto, so a licence review done from the
    doc lists a copyleft component the binary does not contain; and it said /analyze
    concurrency is a semaphore sized to `cpu_count//2`, when main.py runs those routes
    on a dedicated pool sized by _analysis_workers() from TENTACLE_ANALYZE_WORKERS or
    the cgroup quota, deliberately not the host core count. Both are derived from the
    tree: the doc may name pitchfinder only while the lockfile carries it, and must name
    the env var while main.py reads it."""
    doc = read("docs/ARCHITECTURE.md")
    lock = read("package-lock.json")
    if '"node_modules/pitchfinder"' not in lock:
        assert "pitchfinder" not in doc, (
            "ARCHITECTURE.md names pitchfinder, which is no longer in the lockfile"
        )
    main_py = read("apps/server/app/main.py")
    if "TENTACLE_ANALYZE_WORKERS" in main_py:
        assert "TENTACLE_ANALYZE_WORKERS" in doc, (
            "main.py sizes the analysis pool from TENTACLE_ANALYZE_WORKERS; ARCHITECTURE.md "
            "does not say so"
        )
        assert not re.search(r"semaphore sized to `cpu_count", doc), (
            "ARCHITECTURE.md still describes the cpu_count//2 semaphore main.py replaced"
        )


def test_the_runner_doc_inventories_every_ci_job():
    """docs/self-hosted-runner.md said "Five jobs" and told whoever reverts to
    GitHub-hosted runners to swap `runs-on` "in all five" — two jobs after the
    workflow grew `image` and `advisories`. A reverter following it leaves two jobs
    pointed at a self-hosted label that no longer exists, so they queue forever and
    `ci` never reports. The count and the list are derived from the workflow."""
    import yaml

    jobs = list(yaml.safe_load(read(".github/workflows/ci.yml"))["jobs"])
    doc = read("docs/self-hosted-runner.md")
    words = {2: "Two", 3: "Three", 4: "Four", 5: "Five", 6: "Six", 7: "Seven", 8: "Eight",
             9: "Nine", 10: "Ten"}
    n = len(jobs)
    assert f"{words[n]} jobs (`.github/workflows/ci.yml`)" in doc, (
        f"ci.yml has {n} jobs; the doc's inventory heading says otherwise"
    )
    assert f"in all {words[n].lower()} jobs" in doc, (
        f"the GitHub-hosted revert must name all {n} jobs"
    )
    section = doc[doc.index(f"{words[n]} jobs"):doc.index("\n## ", doc.index(f"{words[n]} jobs"))]
    for job in jobs:
        assert f"**`{job}`**" in section, f"job {job!r} is missing from the inventory"


def test_no_document_presents_compare_as_something_that_ships():
    """There is no /compare route and no compare/ code area on either side. ARCHITECTURE
    calls itself the source of truth for cross-cutting design, so its version of this was
    the authoritative wrong answer; the branch maps routed a section at a directory that
    does not exist."""
    if (ROOT / "apps/server/app/compare").exists() or (ROOT / "apps/app/src/compare").exists():
        pytest.skip("compare ships again — the docs are allowed to describe it")

    for rel in ("README.md", "CLAUDE.md", "docs/ARCHITECTURE.md", "apps/server/DEPLOY.md"):
        lines = read(rel).splitlines()
        heading = ""
        for i, line in enumerate(lines):
            if line.startswith("## "):
                heading = line
            if not COMPARE_CLAIM.search(line):
                continue
            # Allowed only where the surrounding prose says it is gone: inside a section
            # whose heading marks it parked, or with the marker within two lines.
            if REMOVAL_MARKER.search(heading):
                continue
            window = " ".join(lines[max(0, i - 2) : i + 3])
            assert REMOVAL_MARKER.search(window), (
                f"{rel}:{i + 1} describes compare as live: {line.strip()!r} — it was "
                "removed from main (see docs/future/COMPARE.md)"
            )
