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


def test_the_registry_keeps_a_build_to_roll_back_to():
    """deploy.sh pushes a sha tag so a bad roll has somewhere to go; keep those alive.

    The task definition pins :latest, which after a bad deploy means the bad build — the
    sha tag is the only name a rollback can use. "Keep the last 2, tagStatus any" expired
    it after two further deploys, so the way back lasted about a day.
    """
    deploy = (Path(__file__).resolve().parents[1] / "deploy.sh").read_text()
    assert 'docker push "${REPO}:${GIT_SHA}"' in deploy, "no immutable tag is pushed"

    text = (INFRA / "ecr.yaml").read_text()
    policy = json.loads(text[text.index("{") : text.rindex("}") + 1])
    tagged = [r for r in policy["rules"] if r["selection"]["tagStatus"] == "tagged"]
    assert tagged, "no rule scoped to tagged images"
    assert all(r["selection"]["tagStatus"] != "any" for r in policy["rules"]), (
        "a tagStatus:any rule expires tagged releases along with untagged layers"
    )
    assert tagged[0]["selection"]["countNumber"] >= 5, tagged[0]
