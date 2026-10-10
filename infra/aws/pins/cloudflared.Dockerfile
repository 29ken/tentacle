# NOT BUILT. This file exists so Dependabot has something it knows how to watch.
#
# The cloudflared sidecar is pinned in infra/aws/ecs.yaml (CloudflaredImage's Default),
# which Dependabot cannot read. It can read a Dockerfile, so the same tag lives here
# and tests/test_deploy_artifacts.py fails CI whenever the two differ. A Dependabot
# bump therefore arrives as a red PR that says exactly which line in ecs.yaml to move,
# and the stack update that follows is the deploy. Do not add anything else here.
FROM cloudflare/cloudflared:2026.10.0
