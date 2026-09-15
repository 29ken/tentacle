#!/usr/bin/env bash
# deploy-device.sh — build ONE iOS app = origin/main + the union of every in-flight
# section branch (+ this checkout's uncommitted WIP), and install/launch it on a
# connected iPhone. Because every run builds the *union*, it doesn't matter which
# agent runs it or when — the device ends up with ALL features, never one agent's
# build clobbering another's. See CLAUDE.md "Deploying to a physical device".
#
# Usage (run from anywhere in the repo):
#   apps/app/scripts/deploy-device.sh             # stack ALL in-flight branches + local WIP
#   apps/app/scripts/deploy-device.sh --main      # clean build from origin/main only
#   apps/app/scripts/deploy-device.sh --dry-run   # show what would be stacked, no build
#
# Device-agnostic: builds 'generic/platform=iOS', auto-detects the connected device,
# and reads the bundle id from the built app. Override via env: DEVICE_ID, BUNDLE_ID.
#
# Safe on the shared main checkout: it never switches branches or stashes. It overlays
# each branch's web-app files into the working tree (3-way merging any file two branches
# both touch, e.g. styles.css), builds, then restores every touched file on EXIT. The
# local uncommitted WIP is left untouched and is built in. Work in OTHER agents' worktrees
# isn't visible here — push it to its section branch to include it.
set -uo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
APP="$ROOT/apps/app"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

MODE=stack; DRY=0
for a in "$@"; do
  case "$a" in
    --main) MODE=main ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "unknown arg: $a"; exit 2 ;;
  esac
done

git -C "$ROOT" fetch origin --quiet 2>/dev/null || true

# Discover in-flight branches and the web-app files each changes -> pairs (file<TAB>branch).
: > "$TMP/pairs"
if [ "$MODE" = stack ]; then
  for ref in $(git -C "$ROOT" for-each-ref --format='%(refname:short)' refs/remotes/origin); do
    case "$ref" in origin/HEAD|origin/main|origin/infra) continue ;; esac
    [ "$(git -C "$ROOT" rev-list --count "origin/main..$ref" 2>/dev/null)" -gt 0 ] || continue
    git -C "$ROOT" diff --name-only "origin/main...$ref" -- apps/app \
      | grep -E '^apps/app/(src/|public/|index\.html)' | grep -vE '\.db$' \
      | while IFS= read -r f; do printf '%s\t%s\n' "$f" "$ref" >> "$TMP/pairs"; done
  done
fi
FILES="$(cut -f1 "$TMP/pairs" | sort -u)"

if [ "$DRY" = 1 ]; then
  echo "Mode: $MODE"
  if [ -z "$FILES" ]; then echo "(nothing to stack — clean main build)"; else
    echo "Would stack these files (file <- branches):"
    for f in $FILES; do
      printf '  %s  <-  %s\n' "$f" "$(awk -F'\t' -v f="$f" '$1==f{printf "%s ",$2}' "$TMP/pairs")"
    done
  fi
  exit 0
fi

pgrep -f xcodebuild >/dev/null 2>&1 && { echo "ABORT: an xcodebuild is already running — try again when it's done"; exit 1; }

# Snapshot every file we will touch, plus the SPM files cap-sync rewrites.
mkdir -p "$TMP/snap"
for f in $FILES; do
  if [ -e "$ROOT/$f" ]; then mkdir -p "$TMP/snap/$(dirname "$f")"; cp "$ROOT/$f" "$TMP/snap/$f"; fi
done
cp "$APP/ios/App/CapApp-SPM/Package.swift" "$TMP/pkg.swift" 2>/dev/null || true
RESOLVED="$APP/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
cp "$RESOLVED" "$TMP/pkg.resolved" 2>/dev/null || true

restore() {
  echo "--- restoring checkout ---"
  for f in $FILES; do
    if [ -e "$TMP/snap/$f" ]; then cp "$TMP/snap/$f" "$ROOT/$f"; else rm -f "$ROOT/$f"; fi
  done
  [ -f "$TMP/pkg.swift" ] && cp "$TMP/pkg.swift" "$APP/ios/App/CapApp-SPM/Package.swift"
  [ -f "$TMP/pkg.resolved" ] && cp "$TMP/pkg.resolved" "$RESOLVED"
  [ -n "$FILES" ] && git -C "$ROOT" reset -q -- $FILES 2>/dev/null || true
  git -C "$ROOT" status --porcelain
  rm -rf "$TMP"
}
trap restore EXIT

# Overlay each file: single owner -> take its version; multiple -> 3-way stack onto main.
for f in $FILES; do
  owners="$(awk -F'\t' -v f="$f" '$1==f{print $2}' "$TMP/pairs")"
  n="$(printf '%s\n' "$owners" | grep -c .)"
  # A branch may add files in a directory that doesn't exist on main (a feature in a
  # new subfolder). Without this the redirect below fails with "No such file or
  # directory", those files never land, and the build dies on a dangling import from
  # the one file that DID overlay — a confusing failure a long way from its cause.
  mkdir -p "$(dirname "$ROOT/$f")"
  if [ "$n" = 1 ]; then
    git -C "$ROOT" show "$owners:$f" > "$ROOT/$f"
  else
    git -C "$ROOT" show "origin/main:$f" > "$TMP/base" 2>/dev/null || : > "$TMP/base"
    first="$(printf '%s\n' "$owners" | head -1)"
    git -C "$ROOT" show "$first:$f" > "$TMP/acc"
    for b in $(printf '%s\n' "$owners" | tail -n +2); do
      git -C "$ROOT" show "$b:$f" > "$TMP/nxt"
      git merge-file -p "$TMP/acc" "$TMP/base" "$TMP/nxt" > "$TMP/acc2" \
        || { echo "ABORT: 3-way merge conflict on $f across: $owners"; exit 3; }
      mv "$TMP/acc2" "$TMP/acc"
    done
    cp "$TMP/acc" "$ROOT/$f"
  fi
done

cd "$APP"
echo "=== npm run build ==="
npm run build > "$TMP/build.log" 2>&1 || { echo "BUILD FAILED:"; tail -25 "$TMP/build.log"; exit 4; }
tail -2 "$TMP/build.log"
echo "=== npx cap sync ios ==="
npx cap sync ios > "$TMP/sync.log" 2>&1 || { echo "cap sync FAILED:"; tail -15 "$TMP/sync.log"; exit 5; }
# cap sync rewrites the (git-ignored) Xcode project, dropping the alternate-icon
# build settings the Deep skin needs and the localized permission prompts' place
# in the Resources phase — put both back before we build.
node scripts/ios-alternate-icons.mjs || { echo "alternate-icon patch FAILED"; exit 5; }
node scripts/ios-localized-plist.mjs || { echo "localized-plist patch FAILED"; exit 5; }
echo "=== xcodebuild (generic iOS device) ==="
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS' -derivedDataPath ios/DerivedData \
  -allowProvisioningUpdates build > "$TMP/xcode.log" 2>&1
grep -q "BUILD SUCCEEDED" "$TMP/xcode.log" || { echo "XCODEBUILD FAILED:"; tail -25 "$TMP/xcode.log"; exit 6; }
echo "BUILD SUCCEEDED"

APP_PATH="ios/DerivedData/Build/Products/Debug-iphoneos/App.app"
BUNDLE_ID="${BUNDLE_ID:-$(plutil -extract CFBundleIdentifier raw "$APP_PATH/Info.plist" 2>/dev/null || true)}"
DEVICE_ID="${DEVICE_ID:-$(xcrun devicectl list devices 2>/dev/null | grep -i connected \
  | grep -oE '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}' | head -1)}"
[ -n "$DEVICE_ID" ] || { echo "No connected device found — set DEVICE_ID env and re-run."; exit 8; }
[ -n "$BUNDLE_ID" ] || { echo "Couldn't read bundle id — set BUNDLE_ID env and re-run."; exit 8; }
echo "device=$DEVICE_ID bundle=$BUNDLE_ID"

echo "=== install ==="
xcrun devicectl device install app --device "$DEVICE_ID" "$APP_PATH" > "$TMP/install.log" 2>&1 \
  || { echo "install FAILED:"; tail -15 "$TMP/install.log"; exit 7; }
echo "installed"
# Kill any running instance first. `launch` on an already-running app just brings it to the
# FOREGROUND — it does not reload the WKWebView bundle — so without this the device keeps showing
# the OLD JS after a successful install and the deploy looks like it did nothing. Terminate, then
# launch cold so the freshly-installed web bundle is actually loaded.
echo "=== terminate running instance (so the new bundle loads) ==="
RUNNING_PID="$(xcrun devicectl device info processes --device "$DEVICE_ID" 2>/dev/null \
  | awk -v b="/$(basename "$APP_PATH")/" '$0 ~ b && $0 !~ /PlugIns|\.appex|System/ {print $1; exit}')"
if [ -n "$RUNNING_PID" ]; then
  xcrun devicectl device process terminate --device "$DEVICE_ID" --pid "$RUNNING_PID" >/dev/null 2>&1 \
    && echo "terminated pid $RUNNING_PID" || echo "terminate skipped"
else
  echo "not running"
fi
echo "=== launch ==="
if xcrun devicectl device process launch --device "$DEVICE_ID" "$BUNDLE_ID" > "$TMP/launch.log" 2>&1; then
  echo "launched"
else
  echo "launch failed — if the phone is locked, unlock it and re-run, or just tap the app icon"
fi
echo "=== DONE: all stacked features are on the device ==="
