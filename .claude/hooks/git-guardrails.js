#!/usr/bin/env node
'use strict';
// Tentacle git guardrails — PreToolUse(Bash) hook.
// Blocks the commits/pushes CLAUDE.md forbids. Fails OPEN on any internal error
// so it never bricks the Bash tool. Override once with TENTACLE_ALLOW_GIT=1.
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
if (!cmd || !/\bgit\b/.test(cmd)) process.exit(0);
if (process.env.TENTACLE_ALLOW_GIT === '1') process.exit(0);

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

const isCommit = /\bgit\s+commit\b/.test(cmd);
const isAdd    = /\bgit\s+add\b/.test(cmd);
const isPush   = /\bgit\s+push\b/.test(cmd);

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
  if (/(--force\b|--force-with-lease|\s-f\b)/.test(cmd)) {
    deny('Force-push is not allowed — never force-push a shared branch (CLAUDE.md).');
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
  for (const seg of cmd.split(/&&|\|\||;|\|/)) {
    if (!/\bgit\s+push\b/.test(seg)) continue;
    const after = seg.trim().split(/\s+/);
    const rest = after.slice(after.indexOf('push') + 1);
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
  for (const seg of cmd.split(/&&|\|\||;|\|/)) {
    if (!/\bgit\s+push\b/.test(seg)) continue;
    const toks = seg.trim().split(/\s+/);
    const rest = toks.slice(toks.indexOf('push') + 1);
    const positional = rest.filter(t => t && !t.startsWith('-'));   // remote + refspecs
    // explicit "...main" ref pushed (origin main, HEAD:main, refs/heads/main)
    if (positional.includes('main') || rest.some(t => /(^|[:/])main$/.test(t))) { toMain = true; break; }
    // bare push (no explicit branch) while sitting on main → pushes main
    if (positional.length <= 1 && git('symbolic-ref --short HEAD').trim() === 'main') { toMain = true; break; }
  }
  if (toMain) {
    deny('Never push to main. Push your section branch (git push -u origin <section>) ' +
      'and let the user open & merge the PR on GitHub.');
  }
}

process.exit(0);
