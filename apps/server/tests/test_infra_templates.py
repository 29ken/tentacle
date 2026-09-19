"""Guards on the CloudFormation templates in infra/aws.

Nothing else reads these files. They are applied by hand, months apart, by whoever is
deploying — and their failures are quiet: a database the task has no network path to
still deploys, a security-group id pasted from the console still deploys, two clusters
sharing one master password still deploys. Each test below states an invariant that
holds across templates, because that is where the gaps have been: a comment in one file
promising something another file does not do.

The templates use CloudFormation's short intrinsic tags (!Ref, !Sub, !GetAtt), which
plain safe_load rejects, so the loader below turns each into the mapping form it is
sugar for — `!Ref X` becomes {"Ref": "X"} — which is also easier to assert against.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import yaml

INFRA = Path(__file__).resolve().parents[3] / "infra" / "aws"


class _CfnLoader(yaml.SafeLoader):
    pass


def _intrinsic(loader, suffix, node):
    name = suffix if suffix == "Ref" else f"Fn::{suffix}"
    if isinstance(node, yaml.ScalarNode):
        value = loader.construct_scalar(node)
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node, deep=True)
    else:
        value = loader.construct_mapping(node, deep=True)
    return {name: value}


_CfnLoader.add_multi_constructor("!", _intrinsic)


def _template(name: str) -> dict:
    return yaml.load((INFRA / f"{name}.yaml").read_text(), Loader=_CfnLoader)


def _resources(template: dict, type_: str) -> dict:
    return {k: v for k, v in template["Resources"].items() if v["Type"] == type_}


def _refers_to(node, param: str) -> bool:
    """Whether a property value resolves through {"Ref": param} somewhere inside."""
    if isinstance(node, dict):
        if node.get("Ref") == param:
            return True
        return any(_refers_to(v, param) for v in node.values())
    if isinstance(node, list):
        return any(_refers_to(v, param) for v in node)
    return False


def test_every_database_security_group_the_task_names_is_also_opened_to_it():
    """A DB security-group parameter with no matching ingress is a database the API
    cannot reach.

    The task's only route to Postgres is an ingress rule declared here, on a group owned
    by the database stack — db.yaml's own inline rule admits a single developer address
    and nothing else. The analytics cluster had the parameter documented in
    db-analytics.yaml's output and the sentence "ECS task access is added by ecs.yaml",
    and neither the parameter nor the rule existed. Repointing analytics at it would have
    pointed a SYNC dependency at an unreachable host, parking a thread of the shared pool
    per request until the pool timed out — telemetry taking sign-in down with it.
    """
    ecs = _template("ecs")
    params = [p for p in ecs["Parameters"] if p.endswith("DbSecurityGroupId")]
    assert params, "no database security-group parameter at all"

    ingresses = _resources(ecs, "AWS::EC2::SecurityGroupIngress")
    task_sg = {"Fn::GetAtt": "TaskSecurityGroup.GroupId"}
    for param in params:
        opened = [
            name for name, rule in ingresses.items()
            if _refers_to(rule["Properties"].get("GroupId"), param)
        ]
        assert opened, f"{param} is named but nothing grants the task a path"

    for name, rule in ingresses.items():
        props = rule["Properties"]
        assert props["SourceSecurityGroupId"] == task_sg, name
        assert props["FromPort"] == props["ToPort"] == 5432, name


def test_the_analytics_repoint_checklist_names_the_ingress_step():
    """The comment beside TENTACLE_ANALYTICS_DB is the whole runbook for that change.

    It used to list two steps (write the SSM value, change ValueFrom) and the third —
    give the task a way into that database — was the one that mattered.
    """
    text = (INFRA / "ecs.yaml").read_text()
    start = text.index("- Name: TENTACLE_ANALYTICS_DB")  # the secret, not the parameter
    comment = text[max(0, start - 1200) : start]
    assert "AnalyticsDbSecurityGroupId" in comment, "the repoint comment omits the SG step"


def test_the_two_clusters_do_not_share_one_master_credential():
    """One password for both databases makes any leak of either a leak of both.

    /v1/analytics/events is the app's only unauthenticated write endpoint, so the
    analytics DSN is the likelier of the two to end up in a log or an error body — and
    while both templates resolved the same SSM SecureString, that string was also master
    on the database of accounts, emails, rosters and consent records.
    """
    secrets = {}
    for name in ("db", "db-analytics"):
        text = (INFRA / f"{name}.yaml").read_text()
        line = next(ln for ln in text.splitlines() if "MasterUserPassword:" in ln)
        secrets[name] = line.split("MasterUserPassword:", 1)[1].strip()
    assert secrets["db"] != secrets["db-analytics"], secrets


def test_the_api_can_take_its_database_group_from_the_stack_that_owns_it():
    """The id must be importable, not only pasteable.

    A hand-copied sg-… that is valid but stale — the id of a group db.yaml has since
    replaced — deploys clean and leaves the task with no route to Postgres, visible only
    as every DB-backed route failing. An import is always current, and it also stops
    CloudFormation deleting or replacing the group while this stack depends on it.
    """
    db_outputs = _template("db")["Outputs"]
    assert "DbSecurityGroupId" in db_outputs, "db.yaml does not output its SG id"
    assert "Export" in db_outputs["DbSecurityGroupId"], "the id is not exported"

    ecs = _template("ecs")
    param = ecs["Parameters"]["DbSecurityGroupId"]
    assert "AllowedPattern" in param, "a typo'd id is accepted as-is"

    group = ecs["Resources"]["DbIngressFromTask"]["Properties"]["GroupId"]
    assert "Fn::ImportValue" in json.dumps(group), "the id can only be pasted in"


_IPV4 = re.compile(r"^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:/(\d{1,2}))?\s*$")


def _is_a_real_host_address(value) -> bool:
    """An IPv4 literal that names a specific machine on the internet — as opposed to
    the RFC 5737 documentation blocks (203.0.113.0/24, 198.51.100.0/24, 192.0.2.0/24),
    which exist so an example can be written down without pointing at anyone."""
    m = _IPV4.match(str(value))
    if not m:
        return False
    a, b, c, _d, bits = m.groups()
    a, b, c = int(a), int(b), int(c)
    documentation = (a, b, c) in ((203, 0, 113), (198, 51, 100), (192, 0, 2))
    return not documentation and (bits is None or int(bits) > 8)


def test_no_template_ships_a_host_address_as_a_parameter_default():
    """Both database templates used to default AllowedCidr to the developer's home
    address. A default is a value the repository asserts on every fresh deploy, and a
    residential IP is not a property of the infrastructure: the lease moves, the next
    holder of the address has a rule in a production security group with their name
    on it, and the address itself is personal data sitting in a public-ish tree. The
    deployer supplies it, every time, and an existing stack keeps whatever it has
    (`aws cloudformation deploy` sends UsePreviousValue for a parameter it is not
    given). Examples in descriptions use the documentation ranges, which this test
    lets through on purpose."""
    offenders = []
    for path in sorted(INFRA.glob("*.yaml")):
        template = yaml.load(path.read_text(), Loader=_CfnLoader)
        for name, param in template.get("Parameters", {}).items():
            if "Default" in param and _is_a_real_host_address(param["Default"]):
                offenders.append(f"{path.name}: {name} = {param['Default']}")
    assert not offenders, (
        "parameter default(s) naming a specific host — drop the Default and pass the "
        "value at deploy time:\n  " + "\n  ".join(offenders)
    )


def test_the_database_access_range_is_required_and_says_so():
    """The parameter with no default has to tell the deployer that, or the first fresh
    deploy fails on a required-parameter error with no hint that this is deliberate."""
    for name in ("db", "db-analytics"):
        param = _template(name)["Parameters"]["AllowedCidr"]
        assert "Default" not in param, f"{name}.yaml: AllowedCidr has a Default again"
        description = param["Description"]
        assert "Required" in description and "AllowedCidr=" in description, (
            f"{name}.yaml: AllowedCidr's description does not say it is required and how "
            "to pass it"
        )


DEPLOY_MD = INFRA.parents[1] / "apps" / "server" / "DEPLOY.md"


def _documented_stack_deploys(doc: str) -> list[tuple[str, str]]:
    """(template name, command) for every `aws cloudformation deploy` inside a fenced
    block of the runbook, with backslash continuations joined and trailing `# …`
    comments dropped, so an override on a later line counts and a comment does not."""
    commands, joined, fenced = [], "", False
    for raw in doc.splitlines():
        if raw.strip().startswith("```"):
            fenced = not fenced
            continue
        if not fenced:
            continue
        line = re.sub(r"\s+#.*$", "", raw.rstrip())
        if line.endswith("\\"):
            joined += line[:-1] + " "
            continue
        joined += line
        m = re.search(r"aws cloudformation deploy\b.*--template-file infra/aws/([\w-]+)\.yaml", joined)
        if m:
            commands.append((m.group(1), joined))
        joined = ""
    return commands


def test_the_documented_fresh_database_deploy_names_every_required_parameter():
    """DEPLOY.md shows the command for a fresh deploy of a database stack because
    AllowedCidr lost its Default and a routine update no longer teaches anyone what a
    first deploy needs. The example then passed AllowedCidr alone — but VpcId and
    SubnetIds have no Default either, so pasted as written it stopped on a
    required-parameter error, which is exactly the surprise the paragraph exists to
    prevent. The template says which parameters a fresh deploy must supply; the runbook
    has to name each of them, and a subnet list has to be a list (the subnet group
    needs two AZs), which in `Key=Value` override syntax is a comma with no space."""
    deploys = [(n, c) for n, c in _documented_stack_deploys(DEPLOY_MD.read_text())
               if n.startswith("db")]
    assert deploys, "DEPLOY.md no longer shows a database stack deploy — retire this test"
    for name, command in deploys:
        params = _template(name)["Parameters"]
        required = sorted(p for p, spec in params.items() if "Default" not in spec)
        overrides = re.search(r"--parameter-overrides\s+(.*)$", command)
        assert overrides, f"the documented {name}.yaml deploy passes no parameters:\n  {command}"
        given = dict(
            item.split("=", 1) for item in overrides.group(1).split() if "=" in item
        )
        missing = [p for p in required if p not in given]
        assert not missing, (
            f"the documented {name}.yaml deploy omits {missing}, which have no Default — "
            f"CloudFormation refuses the command as pasted:\n  {command}"
        )
        if "SubnetIds" in given:
            assert "," in given["SubnetIds"], (
                f"{name}.yaml needs at least two subnets; the example passes one: "
                f"{given['SubnetIds']!r}"
            )


PUBLISH_CATALOG = INFRA.parents[1] / "apps" / "server" / "scripts" / "publish_catalog.sh"
LIVE_CATALOG_KEY = "catalog/library_curated.db"


def _catalog_expiry_rule() -> dict:
    bucket = _template("storage")["Resources"]["ScoresBucket"]["Properties"]
    rules = bucket.get("LifecycleConfiguration", {}).get("Rules", [])
    matching = [r for r in rules if r.get("Id") == "expire-catalog-versions"]
    assert matching, "storage.yaml has no expire-catalog-versions lifecycle rule on ScoresBucket"
    return matching[0]


def test_old_catalog_copies_expire_and_the_live_one_never_does():
    """publish_catalog.sh keeps a by-content copy of every catalog it publishes, and
    nothing removed them: one more ~5 MB object per publish, for ever. The rule that
    expires them is keyed on a prefix, and the prefix is the whole safety argument —
    the live key deploy.sh fetches must sit outside it, or the first month of the rule
    deletes the catalog every deploy carries. So the test does not just check the rule
    exists: it checks the live key is not under the prefix, and that the script writes
    its copies under it (a copy written anywhere else is one that never expires)."""
    rule = _catalog_expiry_rule()
    assert rule["Status"] == "Enabled"
    assert rule["ExpirationInDays"] == 30, rule
    prefix = rule["Prefix"]
    assert prefix.endswith("/") and prefix.startswith("catalog/"), prefix
    assert not LIVE_CATALOG_KEY.startswith(prefix), (
        f"the lifecycle prefix {prefix!r} covers the live catalog {LIVE_CATALOG_KEY!r} — "
        "the rule would delete the object deploy.sh fetches"
    )

    script = PUBLISH_CATALOG.read_text()
    copies = [
        line for line in script.splitlines()
        if line.startswith("aws s3 cp") and "$SHA" in line
    ]
    assert copies, "publish_catalog.sh no longer keeps a by-content copy — retire this test"
    # `${DEST%/*}` is the live key's directory, i.e. `catalog`; the copy has to land
    # under `${DEST%/*}/<the rest of the prefix>` for the rule to see it.
    tail = prefix[len("catalog/"):]
    for line in copies:
        assert f'"${{DEST%/*}}/{tail}' in line, (
            f"a catalog copy is written outside the expiring prefix {prefix!r}:\n  {line}"
        )
    live = [line for line in script.splitlines() if line.startswith("aws s3 cp") and '"$DEST"' in line]
    assert live, "publish_catalog.sh no longer writes the live key deploy.sh fetches"


def test_the_registry_keeps_a_build_to_roll_back_to():
    """deploy.sh pushes a sha tag so a bad roll has somewhere to go; keep those alive.

    The task definition pins :latest, which after a bad deploy means the bad build — the
    sha tag is the only name a rollback can use. Keeping the last 2 images expired it
    after two further deploys, so the way back lasted about a day.
    """
    deploy = (Path(__file__).resolve().parents[1] / "deploy.sh").read_text()
    assert 'docker push "${REPO}:${GIT_SHA}"' in deploy, "no immutable tag is pushed"

    rules = _lifecycle_rules()
    keeps = [r for r in rules if r["selection"]["countType"] == "imageCountMoreThan"]
    assert keeps, "nothing keeps a fixed number of builds"
    assert min(r["selection"]["countNumber"] for r in keeps) >= 5, keeps


def _lifecycle_rules() -> list[dict]:
    text = (INFRA / "ecr.yaml").read_text()
    return json.loads(text[text.index("{") : text.rindex("}") + 1])["rules"]


def test_the_lifecycle_policy_matches_what_ecr_documents():
    """The one change here that nothing in the repo or CI can check for real.

    CloudFormation carries LifecyclePolicyText through as an opaque string and cfn-lint
    does not parse it, so the first thing that validates it is ECR's PutLifecyclePolicy —
    in the account, during the stack update, where a rejection means a failed deploy and
    a rollback. This is the documented schema (ECR "Lifecycle policy properties"),
    including the rule most easily missed: a `tagStatus: any` rule must have the highest
    rulePriority and be evaluated last.
    """
    rules = _lifecycle_rules()
    assert rules, "no rules at all"

    priorities = [r["rulePriority"] for r in rules]
    assert len(set(priorities)) == len(priorities), f"rulePriority must be unique: {priorities}"

    for rule in rules:
        sel, action = rule["selection"], rule["action"]
        assert action["type"] in ("expire", "transition"), action
        assert sel["tagStatus"] in ("any", "tagged", "untagged"), sel
        assert sel["countType"] in (
            "imageCountMoreThan", "sinceImagePushed", "sinceImagePulled", "sinceImageTransitioned",
        ), sel
        assert isinstance(sel["countNumber"], int) and sel["countNumber"] > 0, sel
        has_unit = "countUnit" in sel
        assert has_unit == sel["countType"].startswith("sinceImage"), sel
        assert not has_unit or sel["countUnit"] == "days", sel
        lists = [k for k in ("tagPrefixList", "tagPatternList") if k in sel]
        if sel["tagStatus"] == "tagged":
            assert lists, "a tagged rule must name a tagPrefixList or a tagPatternList"
        else:
            assert not lists, f"{sel['tagStatus']} rules must omit both tag lists"
        for pattern in sel.get("tagPatternList", []):
            assert pattern.count("*") <= 4, f"at most four wildcards per pattern: {pattern}"

    anys = [r for r in rules if r["selection"]["tagStatus"] == "any"]
    assert len(anys) <= 1, "more than one tagStatus:any rule"
    for rule in anys:
        assert rule["rulePriority"] == max(priorities), "a tagStatus:any rule must be last"
