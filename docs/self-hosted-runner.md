# CI on a self-hosted runner

CI runs on a Mac in the house, not on GitHub's fleet. This is why, how to set it
up, and what to do when it breaks.

## Why

GitHub Free includes 2,000 Actions minutes/month on private repos. Measured over
the 30 days to 2026-07-15, this repo merged **355 PRs** — 12–15/day, spiking to 36.
Each merge billed roughly 30 minutes (a `pull_request` run *and* a redundant
`push: main` run, each billing its client and server jobs separately at ~5 and
~10 min). That's **~10,650 min/month against a 2,000 allowance** — about 5x over,
which is what exhausted July's quota well before the Aug 1 reset.

Trimming was not enough on its own. Dropping the duplicate `push: main` run and
scoping each job to the half of the repo it tests still lands at **~3,240 min/month
— comfortably over quota**. The only free ways out were making the repo public
(it's a commercial app, so no) or self-hosting.

[GitHub's billing docs](https://docs.github.com/en/billing/managing-billing-for-your-products/about-billing-for-github-actions)
are unambiguous: *"GitHub Actions usage is free for self-hosted runners."* No
minute cap, on any plan, private repos included. We pay in electricity and the
Mac's wall-clock instead — roughly 110 min/day at current volume.

**One caveat worth tracking:** GitHub
[announced a $0.002/min platform charge for self-hosted runners](https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/)
from March 2026, then postponed it pending re-evaluation. It's free today, but
that's a postponement, not a guarantee. At our volume it would cost roughly
$5/month if reinstated — worth knowing, not worth pre-empting.

## Setup

From the repo root, with the Mac plugged in:

```bash
./infra/runner/setup.sh <registration-token>
```

Get the token from **GitHub → repo Settings → Actions → Runners → New self-hosted
runner** (the `--token` value in the snippet GitHub shows). It's single-use and
expires about an hour after it's issued, so copy it immediately before running.

The script is idempotent — re-run it freely. It will:

1. `brew install postgresql@16` and start it as a login service, and install the
   pinned toolchains beside it: `node@22`, the Python the server image runs (read
   from `apps/server/Dockerfile`'s `FROM` line — `python@3.12` today; nothing else
   spells the version, `infra/ci/python-version.sh` prints it) and `ffmpeg`.
2. Create a `postgres` superuser and a scratch `tentacle_test` database, so the
   suite gets the exact DSN it had under the old service container.
3. Download the runner, register it with the labels `self-hosted, macOS`, and
   install it as a launchd service so it comes back after a reboot.

**Re-run it when the image's Python moves.** The runner reads its `.path` once, when
the listener starts, so after `FROM python:3.11-slim` became `3.12` every runner kept
listening with the old keg first. CI does not wait for that: each Python-using job
prepends the pinned keg to its own `PATH` (`infra/ci/python.sh`) and fails naming
`brew install python@<X.Y>` if the keg is not on the host at all. The re-run is what
puts the keg into `.path` and restarts the runners so the two agree again.

Verify at `https://github.com/29ken/tentacle/settings/actions/runners` — the
runner should read **Idle**. Open any PR and the checks should pick it up.

### Why Postgres is a brew service, not a container

The old workflow used a `postgres:16-alpine` service container. GitHub only
supports `services:` on **Linux** runners — on macOS the block is silently
ignored, and every Postgres-backed test would quietly skip. So Postgres lives on
the host instead, and `ci.yml` fails loudly (`pg_isready`) rather than skipping
if it isn't up.

The `tentacle_test` database is **scratch**. Every `pg_db` test drops and
recreates its `public` schema. Never point that DSN at anything real.

### A container runtime, for the image job

`Server — container image` builds the production container on every server PR, for
`linux/arm64`, from `requirements.lock.txt` (audit b3#142). It needs a container
runtime on this Mac. Until one is installed the job is **held** — it shows as
*skipped* on every server PR and the `CI` summary carries a warning naming this
section — because the PR that introduced it could not go green without the install,
and neither could any server PR behind it. One-time, as the runner's user:

```bash
brew install colima docker docker-buildx
colima start --arch aarch64 --cpu 2 --memory 4 --disk 20   # a VM; arm64 to match Fargate
brew services start colima                         # so it survives a reboot
docker info                                        # must succeed before the next step
gh variable set CI_CONTAINER_RUNTIME --body ready  # releases the hold; the job now RUNS
```

From then on a missing runtime fails the job with the exact command, rather than
skipping: a skipped build with the variable set would be the deploy-time surprise back
again with a green tick on it.

Colima rather than Docker Desktop because the runner is a background user account:
Desktop wants a logged-in GUI session, Colima is a `brew services` daemon. The job
also diffs the image's `pip freeze` against the lock; a mismatch is a platform-marker
difference in the lock, fixed by regenerating it inside the image
(`apps/server/scripts/lock_requirements.sh` does that once Docker is present).

### Disk hygiene on the host

The host disk is the binding constraint on this machine (ci.yml says so where it sweeps
venvs), and on 2026-09-15 it hit 99% in the middle of an `xcodebuild`. Most of what fills it
is not anyone's files but caches that regrow on a clock: a ~700 MB server venv per
`requirements` hash per week, three runners' checkouts, npm's tarball cache, and — the big
one — Colima's data disk. That disk is a **sparse 100 GB file** (`--disk` caps it; the
default is 100) that grows as Docker writes layers and never shrinks by itself: after a
week of image builds it held 16 GB for 2 GB of images. `fstrim` inside the VM hands the
freed blocks back to the host, so the fix is hygiene, not a bigger disk.

`infra/runner/host-cleanup.sh` does that hygiene, once a week, as the runner's user:

```bash
infra/runner/host-cleanup.sh              # run once, now; prints to ~/Library/Logs/tentacle-host-cleanup.log
infra/runner/host-cleanup.sh --install    # launchd, Sundays 03:30 (a missed run fires at the next wake)
```

It removes only what no running job can hold — venvs by the workflow's own 8-idle-day rule,
dangling images and week-old containers/build cache, then `fstrim`; Claude Code job scratch
idle 14+ days; the npm cache past 3 GB; week-old updater leftovers; `brew cleanup`. It
never touches Xcode's device symbols, Claude Desktop's VM bundle, the Colima VM itself, or
the owner's apps and downloads — and it logs each of those sizes at the end of every run so a
full disk is never a mystery. `--uninstall` removes the schedule.

## What the workflow does

Seven jobs (`.github/workflows/ci.yml`):

- **`changes`** — diffs the PR against its base and decides which parts are
  affected. ~10s.
- **`client`** / **`server`** — the real work, each skipped when its half is
  untouched. Of 355 recent PRs, 208 were client-only and 48 server-only, so ~72%
  of runs skip a job entirely. (91 genuinely touched both and still run the lot.)
- **`infra`** — `cfn-lint` over `infra/aws/*.yaml`, only when a template moved.
  Those stacks are applied by hand from `apps/server/PENDING_DEPLOYS.md`, so
  without this the first thing to read a template after a merge was
  `aws cloudformation deploy` days later, on someone else's machine. Offline
  parse: no credentials, nothing that can see the account.
- **`image`** — builds the API container on server PRs and diffs its `pip freeze`
  against `requirements.lock.txt`, so the lock is proven on linux/arm64 before a
  deploy installs it. Needs a container runtime on the host (§ A container
  runtime); held by `vars.CI_CONTAINER_RUNTIME` until that is installed.
- **`advisories`** — `npm audit` and `pip-audit` over the two lockfiles through
  `infra/ci/audit.sh`, on every PR; fails on a high/critical npm advisory or any
  pip one not waved through in `infra/ci/audit-ignore.json`.
- **`ci`** — always runs; fails if anything upstream failed.

Two deliberate choices:

**No `push: main` trigger.** A merge runs the identical commit the PR just
tested. Since features only reach `main` by PR merge, nothing lands untested —
the second run only ever reconfirmed the first.

**Point branch protection at `ci`, not at `client`/`server`.** A skipped job does
*not* satisfy a required status check — it sits pending forever, and a
server-only PR would never become mergeable. The `ci` job exists precisely to be
the one stable required check. Know what that is worth today, though: the repo
is private on the GitHub Free plan, which offers neither branch protection nor
rulesets on private repositories (`gh api repos/29ken/tentacle/branches/main/protection`
answers 403 "Upgrade to GitHub Pro or make this repository public"). Until one of
those happens the check is advisory — `gh pr merge` on a red PR succeeds and a
direct push to `main` is refused by nothing but the local `git-guardrails` hook —
and "only merge green" is a rule people keep, not one GitHub enforces.

## Trust boundary

**CI executes pull-request code as Ken, on Ken's Mac.** That is the whole security
model, and it is worth stating plainly because nothing in the workflow makes it
obvious. `npm ci` runs every dependency's install scripts; `npm run build`, `npm run
test` and `pytest` run the PR's own code. All of it runs as the account that owns the
runner, so anything that account can read, a pull request can read.

Today that account can reach `~/.ssh/id_ed25519`, the `gh` CLI's token
(`~/.config/gh/hosts.yml`) — a key that can push to this repo and a token authenticated
as `29ken` — and the runner's **own** registration credentials
(`~/actions-runner/<name>/.credentials`), which are enough to impersonate the runner
itself. (`~/.aws` does not currently exist on this machine; AWS auth happens through
`aws sso login`, and if you ever run that here, its cached credentials land in reach
too.) The `_venvs` cache is shared across runs, so a PR that writes into it also affects
later runs on other branches: a file dropped into that venv's `site-packages` is
imported by every later `pytest`, on every branch, and re-running `setup.sh` does not
clear it. The `server` job now rebuilds any venv older than a week, which **bounds** that
window — a week rather than "until requirements.txt next changes" — but only option
(b) below actually closes it.

Every run prints what it can reach — that is the **Report what this job can reach**
step — so this stays visible rather than becoming folklore. It names the credentials in
reach *and*, separately, the caches this job writes that later runs execute
(`_venvs`, `_tools`, `~/.npm`, the playwright download cache), so the "nothing sensitive
in this job's HOME" line on an isolated runner cannot be read as "nothing carries over".

### What holds the line right now

1. **GitHub does not run fork PRs at all.** Settings → Actions → General → **Fork
   pull request workflows**. On a private repo the default is that fork PRs do not
   run, and turning them on is an explicit choice; "Require approval for all outside
   collaborators" is the same line held one notch looser. This is the control that
   actually enforces the boundary, and the only one in this list a pull request cannot
   edit — so check its value in Settings rather than inferring it from this file, and
   never enable fork runs without doing the isolation below first. Note that *read*
   access is enough to fork a private repo; write access is not required.

   **Ruled 2026-09-12 (audit b3#114): set it explicitly, do not rely on the default.**
   Settings → Actions → General → Fork pull request workflows from outside
   collaborators → **Require approval for all outside collaborators** — belt and
   braces, so the boundary survives the repository ever going public or the default
   ever changing. This is a click in GitHub settings, invisible from the tree; when
   it has been done, record the date here: _set on: ________ by: ________._
   Note the name: on a **private** repository the setting that applies is "Run
   workflows from fork pull requests" (off by default); "Require approval for all
   outside collaborators" is the public-repository control, and the ruling's
   wording names that one. _Verified 2026-09-14 by read-only
   `gh api repos/29ken/tentacle/actions/permissions/fork-pr-workflows-private-repos`:
   `run_workflows_from_fork_pull_requests: false` — control 1 holds today._
2. **CI refuses fork PRs itself** — the first step of the first job, before anything is
   checked out, failing rather than skipping (a skipped job reports success, and a
   green tick on code nobody ran is worse than a red one). Keep it, but know what it
   is: `on: pull_request` evaluates the head branch's copy of `ci.yml`, so a fork PR
   authors that step and could simply delete it. It catches the honest mistake — a
   contributor who pushed to a fork out of habit — and control 1 is what holds the
   line. If fork runs ever have to be allowed, this refusal has to move somewhere a PR
   cannot rewrite: a `pull_request_target` gate job (base-branch workflow) that the
   self-hosted jobs `needs:`, or the untrusted half onto a GitHub-hosted ephemeral
   runner.
3. **The repo is private.** Making it public under this topology would hand every
   stranger's PR the machine. **Don't** — not without doing the isolation below first.
4. `permissions: contents: read`, so the workflow's own `GITHUB_TOKEN` is not a lever.

So the trust boundary is "who has write access to this repo" **only while control 1
holds**. Nothing in the tree can prove it does.

### Making it actually isolated

In rough order of effort, any one of these removes the credentials from reach:

**a. Give the runner its own account** (an afternoon, no ongoing cost). Create a
standard macOS user with no SSH keys, no `gh` login, no AWS profile; install the
runner under it; re-run `infra/runner/setup.sh` as that user. Homebrew is shared
(`/opt/homebrew`), so Node/Python/Postgres need no reinstall — but the Postgres
service and the `_venvs`/playwright caches are per-user, so expect the first run to
rebuild them. Then, as that user:

```bash
touch ~/.tentacle-ci-isolated
```

That marker flips the preflight from warning to **failing** if credentials ever reappear
in its HOME, which is what keeps this fixed rather than fixed-once. It is a file and not
an environment variable on purpose: this runner is a launchd service, and its environment
does not reach a job's steps (`.env` is only read by a foreground `./run.sh`, and
`runsvc.sh` exports `.path` and nothing else — the same wrinkle documented for
`AGENT_TOOLSDIRECTORY`). A file is also the honest shape for the claim, since what is
being asserted is a property of the machine.

**b. Run it in a VM** (a day, some RAM). A macOS or Linux guest that CI owns; snapshot
it and roll back per run for true ephemerality. This is the only option that also
protects against a PR poisoning the caches for later runs.

**c. Go back to GitHub-hosted for untrusted work.** See the last section — it costs
minutes, but GitHub's runners are ephemeral by construction.

**Not viable here:** `npm ci --ignore-scripts`. It is the usual advice for exactly this
threat, but esbuild and playwright fetch their binaries in `postinstall`, so the build
and the browser probes stop working. It would also do nothing about `npm run build`
and `pytest`, which are the PR's own code either way.

**What is done instead is to keep the list of install scripts short.** `gl`
(headless-gl), which opensheetmusicdisplay lists as an optional dependency for a
server-side WebGL backend this app never loads, used to be the worst of them: a
node-gyp build with a prebuilt-binary download, running on every `npm ci` for code
nothing here imports. The root `package.json` overrides it with the empty stub in
`infra/npm-stubs/gl`, so the lock carries no install script for it and the runner
never runs one; `apps/server/tests/test_ci_workflow.py` fails if an OSMD bump ever
drops the override. Each remaining install script is a package whose script the
build actually needs.

## When it breaks

**Checks sit queued and never start.** The runner is offline. It's a Mac: check
it's awake and on the network.

```bash
cd ~/actions-runner/tentacle-mac && ./svc.sh status
tail -f _diag/Runner_*.log        # healthy looks like: "Listening for Jobs"
```

Do not trust `svc.sh status`. It prints the launchctl line verbatim, and

```
Started:
- 0 actions.runner.29ken-tentacle.tentacle-mac
```

means **not running** — the leading `-` is an absent PID. This is the same
launchd pend described below, and it hits the runner's own agent too. Force it:

```bash
launchctl kickstart -p gui/$(id -u)/actions.runner.29ken-tentacle.tentacle-mac
pgrep -f Runner.Listener   # the real check — a PID means it's up
```

Sleep is the usual culprit — a sleeping Mac takes no jobs. `caffeinate -s` while
you wait on a PR, or turn sleep off in Settings → Battery if it's plugged in.

**`Postgres will not start on the runner host`.** The `server` job tries to start
it and force-spawn it before giving up, so if you see this the host needs a look:

```bash
brew services info postgresql@16
tail -20 /opt/homebrew/var/log/postgresql@16.log
pg_ctl -D /opt/homebrew/var/postgresql@16 start   # does it run outside launchd?
```

### The launchd quirk this hit on setup

On macOS 26.5, `brew services start postgresql@16` prints **"Successfully
started"** and then does nothing at all. `launchctl print` shows the job loaded
but never spawned:

```
state = not running
runs = 0
pended nondemand spawn = speculative
last exit code = (never exited)
```

launchd accepted the job and indefinitely deferred its `RunAtLoad` spawn, so no
log file is written — which makes it look like Postgres crashed silently when it
never actually started. Postgres is fine; `pg_ctl start` works. The fix is to
force the spawn:

```bash
launchctl kickstart -p gui/$(id -u)/homebrew.mxcl.postgresql@16
```

Both `setup.sh` and the `server` job do this automatically now. Worth knowing
because the runner's own service (`svc.sh install`) is a LaunchAgent too and can
plausibly land in the same state — same fix, swapping in its label
(`actions.runner.*`, see `launchctl list | grep actions`).

**`python3.12 is not installed on this runner host`** (whatever version the message
names) from the "Put the pinned Python on the PATH" step. The image's interpreter moved
and the keg is not on this Mac yet. On the host:

```bash
brew install python@3.12             # the version the message names
for r in tentacle-mac tentacle-mac-2 tentacle-mac-3; do   # one run per registered runner
  ./infra/runner/setup.sh --refresh "$r"                   # rewrites its .path, restarts it
done
```

The step reads the version from `apps/server/Dockerfile`, so a PR that moves the image
is also the PR that starts asking for the new keg — expect this once per interpreter
move, on the first server PR after it merges, and never on a keg the runner already has.

**`tar: command not found`** (or `git`, `psql`) — usually while unpacking
`actions/checkout`, before any of our own steps run. The runner's `.path` file is
wrong.

`.path` is **one colon-separated PATH string**, not one entry per line:

```
/opt/homebrew/opt/postgresql@16/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
```

Write it line-per-entry and the entries are silently unusable — `/usr/bin` drops
off, and `tar` disappears even though `/usr/bin/tar` obviously exists. It must
keep the system paths; `checkout` and everything after it needs `tar` and `git`.
`setup.sh` now writes a single line and verifies `tar`, `git`, `psql` and
`pg_isready` all resolve before it finishes. To repair:

```bash
./infra/runner/setup.sh --refresh [runner-name]   # default tentacle-mac; once per runner
```

**`Error: mkdir: /Users/runner: Permission denied`** during `setup-python` or
`setup-node`. Those actions install into `$AGENT_TOOLSDIRECTORY`, falling back to
`$RUNNER_TOOL_CACHE` — which resolves to `/Users/runner/hostedtoolcache`, correct
only on GitHub's own macOS images, where the account is literally named `runner`.
Here the account is `kenk`, so it tries to create `/Users/runner` and is denied.

The obvious fix — `AGENT_TOOLSDIRECTORY` in the runner's **`.env`** — does not
work as a service, and this is worth knowing before you lose an hour to it. The
launchd service runs `runsvc.sh`, which exports `.path` and nothing else. It
never reads `.env`. That file only applies to foreground `./run.sh`.

So the variable is set in two places, both needed:

1. **`runsvc.sh`**, at its own `# insert anything to setup env when running as a
   service` hook — this is what makes it work as a service. `setup.sh` patches it.
2. **The workflow**, as a step before `setup-python`/`setup-node`. This is the
   durable one: the runner **auto-updates itself** and will overwrite
   `runsvc.sh`, silently reverting fix 1.

To repair (the token argument is required by the usage but unused here, since
the runner is already registered):

```bash
./infra/runner/setup.sh --refresh [runner-name]   # default tentacle-mac; once per runner
```

To check it actually took effect — read the live process, don't trust the file:

```bash
ps eww -p "$(pgrep -f Runner.Listener | head -1)" | tr ' ' '\n' | grep AGENT_TOOLS
```

The cache lives at `~/actions-runner/_tools`, deliberately outside any single
runner's directory so a second runner shares one copy of each toolchain rather
than downloading its own.

**Jobs queue behind each other on busy days.** One runner runs one job at a time.
At ~110 min/day this is usually invisible, but a 36-PR day is ~5 hours of runner
time. Add a second runner — a fresh token and a different name, same script:

```bash
./infra/runner/setup.sh <new-token> tentacle-mac-2
```

They share the `self-hosted, macOS` labels and GitHub distributes across them.

**Deploys and CI fighting over the machine.** CI compiles while `xcodebuild` is
trying to. If a device deploy is slow, `./svc.sh stop` the runner, deploy, then
`./svc.sh start`.

## Going back to GitHub-hosted

If the free minutes ever stop mattering (a paid plan, or the repo goes public),
revert to GitHub's fleet by swapping `runs-on: [self-hosted, macOS]` for
`runs-on: ubuntu-latest` in all seven jobs (`grep -n runs-on .github/workflows/ci.yml`
— a job left on the self-hosted label queues forever and `ci` never reports), and
restoring the `services: postgres`
block on the `server` job — service containers work again on Linux. The
`changes`/`ci` job structure is worth keeping either way; it isn't specific to
self-hosting.
