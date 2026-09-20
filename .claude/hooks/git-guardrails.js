#!/usr/bin/env node
'use strict';
// Tentacle git guardrails — PreToolUse(Bash) hook.
// Blocks the commits/pushes/merges CLAUDE.md forbids. Fails OPEN on any internal
// error so it never bricks the Bash tool. Override once with TENTACLE_ALLOW_GIT=1.
// `gh pr merge` is covered too: settings.json pre-approves it, so nothing else would.
const fs = require('node:fs');
const { execSync } = require('node:child_process');

function git(args) {
  try { return execSync('git ' + args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); }
  catch { return ''; }
}
function deny(msg) {
  process.stderr.write(
    'BLOCKED by Tentacle git guardrail:\n' + msg +
    '\n\nIf this is intentional (e.g. a real community.db reseed), re-run the command with ' +
    'TENTACLE_ALLOW_GIT=1 set, or run it yourself via the ! prefix.\n');
  process.exit(2);
}

let raw = '';
try { raw = fs.readFileSync(0, 'utf8'); } catch { process.exit(0); }
let input;
try { input = JSON.parse(raw || '{}'); } catch { process.exit(0); }
const cmd = (input && input.tool_input && input.tool_input.command) || '';
if (!cmd) process.exit(0);
if (process.env.TENTACLE_ALLOW_GIT === '1') process.exit(0);

// Shell segments — a rule only ever looks at one command, not the whole line.
const SEGMENTS = cmd.split(/&&|\|\||;|\|/);

// `gh pr merge` is pre-approved in settings.json, so this hook is the only place
// CLAUDE.md's merge rules are actually enforced.
for (const seg of SEGMENTS) {
  if (!/\bgh\s+pr\s+merge\b/.test(seg)) continue;
  const bad = [
    [/\s--admin\b/,                  '--admin bypasses required CI — only merge green'],
    [/\s(--squash|-s)\b/,            '--squash strands the section branch — merge commits only'],
    [/\s(--rebase|-r)\b/,            '--rebase rewrites the history — merge commits only'],
    [/\s(--delete-branch|-d)\b/,     '--delete-branch removes a long-lived section branch'],
  ].filter(([re]) => re.test(seg)).map(([, why]) => why);
  if (bad.length) {
    deny('This `gh pr merge` breaks the merge rules in CLAUDE.md:\n  - ' + bad.join('\n  - ') +
      '\n\nUse: gh pr merge <n> --merge');
  }
  if (!/\s(--merge|-m)\b/.test(seg)) {
    deny('`gh pr merge` needs an explicit --merge: the history is merge commits, and the\n' +
      'default is an interactive prompt no agent can answer.\n\nUse: gh pr merge <n> --merge');
  }
  // "Only merge green." GitHub cannot enforce it on this plan (no branch protection on
  // a Free private repo — docs/self-hosted-runner.md), so the hook asks `gh pr checks`
  // itself. Every check must have passed (or been skipped by the change detector) and
  // the `CI` gate must have REGISTERED — a PR opened seconds ago lists only the
  // Dependabot check, which is not green, it is early. Fails open when gh cannot
  // answer at all (offline, unauthenticated): the merge itself will fail the same way.
  const verdict = checksVerdict(prRef(seg));
  if (verdict) {
    if (verdict.gateMissing) {
      deny('The `CI` gate has not reported on this PR yet — the checks are still registering.\n' +
        'Wait for them: gh pr checks <n> --watch, then merge.');
    }
    if (verdict.notGreen.length) {
      deny('This PR is not green — CLAUDE.md says only merge green (re-run a flake once, ' +
        'never merge red):\n  - ' +
        verdict.notGreen.map((c) => c.name + ': ' + c.bucket).join('\n  - ') +
        '\n\nWait or fix: gh pr checks <n> --watch');
    }
  }
}

// The PR the merge names: a number, URL or branch after the verb, skipping flags and
// the values of the flags that take one. Empty means "the current branch", which
// `gh pr checks` resolves the same way.
function prRef(seg) {
  // Declared here, not at module level: the loop above calls prRef() before a
  // module-level const below it would be initialised, and the resulting
  // ReferenceError exited the hook with 1 — which fails OPEN. A function's own
  // const has no such window.
  const MERGE_VALUE_FLAGS = new Set(['--body', '-b', '--body-file', '-F', '--subject', '-t',
    '--match-head-commit', '--author-email', '-A']);
  const toks = seg.trim().split(/\s+/);
  const i = toks.indexOf('merge');
  for (let j = i + 1; j < toks.length; j++) {
    const t = toks[j];
    if (MERGE_VALUE_FLAGS.has(t)) { j++; continue; }
    if (t.startsWith('-')) continue;
    return /^[\w./:#@-]+$/.test(t) ? t : '';
  }
  return '';
}
function checksVerdict(ref) {
  let out = '';
  try {
    out = execSync('gh pr checks ' + (ref ? ref + ' ' : '') + '--json name,bucket',
      { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }).toString();
  } catch (e) {
    // gh exits 1 on a failed check and 8 on a pending one, JSON still on stdout.
    out = (e && e.stdout && e.stdout.toString()) || '';
  }
  let checks;
  try { checks = JSON.parse(out); } catch { return null; }
  if (!Array.isArray(checks)) return null;
  return {
    gateMissing: !checks.some((c) => c && c.name === 'CI'),
    notGreen: checks.filter((c) => c && c.bucket !== 'pass' && c.bucket !== 'skipping'),
  };
}

if (!/\bgit\b/.test(cmd)) process.exit(0);

// Global options may sit between `git` and its verb — `git -C <path> push` is still a
// push. -C/-c and friends take a value; skip it so it isn't mistaken for the verb.
const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
function gitVerb(seg) {
  const toks = seg.trim().split(/\s+/);
  let i = toks.findIndex((t) => t === 'git' || t.endsWith('/git'));
  if (i === -1) return null;
  for (i++; i < toks.length; i++) {
    const t = toks[i];
    if (!t.startsWith('-')) return { verb: t, rest: toks.slice(i + 1) };
    if (GIT_GLOBAL_VALUE.has(t)) i++;
  }
  return null;
}
const VERBS = SEGMENTS.map(gitVerb);
function runs(verb) {
  return VERBS.some((v) => v && v.verb === verb);
}

const FORBIDDEN = [
  [/apps\/server\/_community\/community\.db/, 'community.db is a runtime artifact (commit only on an intentional reseed)'],
  [/App\.xcodeproj\/project\.pbxproj/,        'project.pbxproj is per-machine Xcode/cap-sync churn'],
  [/capacitor\.build\.gradle/,                'capacitor.build.gradle is generated cap-sync churn'],
  [/capacitor\.settings\.gradle/,             'capacitor.settings.gradle is generated cap-sync churn'],
  [/capacitor\.plugins\.json/,                'capacitor.plugins.json is generated cap-sync churn'],
  [/capacitor-cordova-android-plugins\//,     'capacitor-cordova-android-plugins/ is generated cap-sync churn'],
  [/\.patch$/,                                'root *.patch files are runtime artifacts'],
];
function hits(paths) {
  const out = new Set();
  for (let p of paths) {
    p = (p || '').trim();
    if (!p) continue;
    for (const [re, why] of FORBIDDEN) {
      // root *.patch rule applies only to paths with no directory part
      if (why.startsWith('root *.patch') && p.includes('/')) continue;
      if (re.test(p)) out.add(p + '  — ' + why);
    }
  }
  return [...out];
}

const isCommit = runs('commit');
const isAdd    = runs('add');
const isPush   = runs('push');

// Explicit forbidden pathspec typed into the command.
//   git add <path>            → every arg is a pathspec, scan them all
//   git commit ... -- <path>  → only pathspecs after `--`, NOT the -m/-F message
//                               text (which would false-positive if it names the file)
if (isAdd || isCommit) {
  let toks;
  if (isAdd) {
    toks = cmd.split(/\s+/);
  } else {
    const dd = cmd.indexOf(' -- ');
    toks = dd === -1 ? [] : cmd.slice(dd + 4).split(/\s+/);
  }
  const inCmd = hits(toks);
  if (inCmd.length) {
    deny('This command names files that must never be committed:\n  - ' + inCmd.join('\n  - '));
  }
}

// Inspect what a commit would actually include. A *staged deletion* of a forbidden
// file is the remediation (removing the artifact), never a leak — so flag only paths
// being added / modified / renamed-in, never removed.
if (isCommit) {
  const addsAll =
    /\bgit\s+add\b[^&|;]*?(\s-A\b|\s--all\b|\s\.(\s|$))/.test(cmd) ||
    /\bcommit\b[^&|;]*?(\s-a(m)?\b|\s--all\b)/.test(cmd);
  let candidates = [];
  for (const line of git('diff --cached --name-status').split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts[0][0] === 'D') continue;            // deletion — allowed
    candidates.push(parts[parts.length - 1]);     // dest path (handles renames)
  }
  if (addsAll) {
    for (const l of git('status --porcelain').split('\n')) {
      if (!l.trim()) continue;
      if (l[0] === 'D' || l[1] === 'D') continue; // deletion (staged or unstaged) — allowed
      candidates.push(l.slice(3));
    }
  }
  const h = hits(candidates);
  if (h.length) {
    deny('This commit would include files that must never be committed:\n  - ' + h.join('\n  - ') +
      '\n\nUnstage with: git restore --staged <path>   (then commit only intended files).');
  }
}

// Push rules: no force-push, never push to main, and never create OR delete a
// remote branch without permission — add commits to EXISTING branches instead.
if (isPush) {
  // Only the push's OWN flags — `git push origin x && rm -rf tmp` is not a force-push.
  // `-fu` is as much a force as `-f`, so match the whole short-flag CLUSTER, not a lone
  // -f. A leading '+' on a refspec is the third form, handled in the loop below.
  for (const v of VERBS) {
    if (!v || v.verb !== 'push') continue;
    if (v.rest.some((t) => /^(--force(-with-lease)?(=.*)?|-[A-Za-z]*f[A-Za-z]*)$/.test(t))) {
      deny('Force-push is not allowed — never force-push a shared branch (CLAUDE.md).');
    }
  }

  const curBranch = git('symbolic-ref --short HEAD').trim();

  // Does <branch> already exist on <remote>? true / false / null(=unknown).
  // Fast path: the local remote-tracking ref (kept fresh by `git fetch --prune`).
  // Fallback: ask the remote directly, time-bounded so we never hang the tool.
  function remoteHasBranch(remote, branch) {
    if (git('show-ref --verify refs/remotes/' + remote + '/' + branch).trim()) return true;
    try {
      const out = execSync('git ls-remote --heads ' + remote + ' ' + branch,
        { stdio: ['ignore', 'pipe', 'ignore'], timeout: 6000 }).toString();
      const esc = branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('refs/heads/' + esc + '$', 'm').test(out);
    } catch {
      // Offline / timeout: cannot confirm. A create-push would fail anyway, so
      // don't nag — fall through as "unknown" and let the real push decide.
      return null;
    }
  }

  // Flags that consume the next token (so it isn't mistaken for a remote/refspec).
  const VALUE_FLAGS = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);
  for (const v of VERBS) {
    if (!v || v.verb !== 'push') continue;
    const rest = v.rest;
    let isDelete = false;
    const positional = [];
    for (let i = 0; i < rest.length; i++) {
      const t = rest[i];
      if (!t) continue;
      // Shell redirection / background (2>&1, >log, &) — refspecs never contain
      // these, and everything after them is not a refspec. Stop scanning.
      if (/[<>]/.test(t) || t === '&') break;
      if (t === '--delete' || t === '-d') { isDelete = true; continue; }
      if (t.startsWith('-')) { if (VALUE_FLAGS.has(t)) i++; continue; }
      positional.push(t);
    }
    const remote = positional.length ? positional[0]
      : (git('config --get branch.' + curBranch + '.remote').trim() || 'origin');
    let refspecs = positional.slice(1);
    if (refspecs.length === 0) refspecs = curBranch ? [curBranch] : [];

    for (const spec of refspecs) {
      // `git push origin +main` — a leading '+' on the refspec IS --force, and it is the
      // one form that would otherwise slip past both the flag check and the main rule.
      if (spec.startsWith('+')) {
        deny('Force-push is not allowed — a leading "+" on a refspec ("' + spec + '") forces\n' +
          'the push just as --force does. Never force-push a shared branch (CLAUDE.md).');
      }
      const clean = spec.replace(/^\+/, '');
      let src = clean, dst = clean;
      if (clean.includes(':')) { const c = clean.split(':'); src = c[0]; dst = c[1]; }
      let branch = (dst || '').replace(/^refs\/heads\//, '');
      if (branch === 'HEAD') branch = curBranch;              // `push origin HEAD`
      if (!branch) continue;
      if (branch === 'main') continue;                        // handled by the rule below

      // `git push origin :dst` or `--delete dst` removes a remote branch.
      if (isDelete || (clean.includes(':') && src === '')) {
        deny('Deleting the remote branch "' + branch + '" needs permission — this hook keeps\n' +
          'work on existing branches, not tearing them down.');
      }
      if (remoteHasBranch(remote, branch) === false) {
        deny('This push would CREATE a new remote branch "' + remote + '/' + branch + '" on GitHub.\n' +
          'The Tentacle workflow adds commits to an EXISTING section branch — pick one from the\n' +
          'section→branch map instead of creating a new one. Only a genuinely new *section* warrants\n' +
          'a new branch; if that is really the case, re-run the push with TENTACLE_ALLOW_GIT=1.');
      }
    }
  }

  let toMain = false;
  for (const v of VERBS) {
    if (!v || v.verb !== 'push') continue;
    const rest = v.rest;
    const positional = rest.filter(t => t && !t.startsWith('-'));   // remote + refspecs
    // explicit "...main" ref pushed (origin main, HEAD:main, refs/heads/main, +main)
    if (positional.includes('main') || rest.some(t => /(^|[:+/])main$/.test(t))) { toMain = true; break; }
    // bare push (no explicit branch) while sitting on main → pushes main
    if (positional.length <= 1 && git('symbolic-ref --short HEAD').trim() === 'main') { toMain = true; break; }
  }
  if (toMain) {
    deny('Never push to main — it moves only through a merged PR. Push your section branch\n' +
      '(git push -u origin <section>), then: gh pr create --base main --head <section>,\n' +
      'gh pr checks <n> --watch, gh pr merge <n> --merge once green.');
  }
}

process.exit(0);
