#!/bin/bash
# Weekly disk hygiene for the runner host (Ken's Mac). docs/self-hosted-runner.md § Disk hygiene.
#
#   infra/runner/host-cleanup.sh              run the cleanup once, now
#   infra/runner/host-cleanup.sh --install    schedule it: launchd, Sundays 03:30, as this user
#   infra/runner/host-cleanup.sh --uninstall  remove the schedule
#
# Everything this removes is regenerable — a cache, a build artifact, or scratch that no
# running job can still hold — and each category was approved for unattended removal on
# 2026-09-16, when the disk hit 99% mid-xcodebuild. Big things it deliberately leaves alone
# are listed at the end of every run so the disk number is never a mystery.
# Log: ~/Library/Logs/tentacle-host-cleanup.log
set -u
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

LABEL="com.tentacle.host-cleanup"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

case "${1:-}" in
  --install)
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>$SELF</string>
	</array>
	<key>StartCalendarInterval</key>
	<dict>
		<key>Weekday</key><integer>0</integer>
		<key>Hour</key><integer>3</integer>
		<key>Minute</key><integer>30</integer>
	</dict>
	<key>RunAtLoad</key><false/>
	<key>StandardOutPath</key><string>$HOME/Library/Logs/tentacle-host-cleanup.launchd.log</string>
	<key>StandardErrorPath</key><string>$HOME/Library/Logs/tentacle-host-cleanup.launchd.log</string>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "scheduled: $LABEL runs $SELF every Sunday 03:30 (a missed run fires at the next wake)"
    echo "log: ~/Library/Logs/tentacle-host-cleanup.log"
    exit 0 ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    rm -f "$PLIST"
    echo "unscheduled $LABEL"
    exit 0 ;;
  "") ;;
  *) echo "usage: $0 [--install|--uninstall]" >&2; exit 2 ;;
esac

LOG="$HOME/Library/Logs/tentacle-host-cleanup.log"
mkdir -p "$(dirname "$LOG")"
exec >>"$LOG" 2>&1
echo "===== $(date '+%F %T') start"
free_mb() { df -m /System/Volumes/Data | tail -1 | awk '{print $4}'; }
B=$(free_mb)

# 1. CI venvs — the workflow's own sweep rule (ci.yml "Sweep venvs"): a job is capped at
#    60 minutes, so a server-* venv untouched for 8+ days cannot be open in a running job,
#    which is what makes deleting it safe while other runners are mid-suite. The tool venvs
#    (pip-audit, cfn-lint) are not week-keyed and go after 30 idle days.
V="$HOME/actions-runner/_venvs"
if [ -d "$V" ]; then
  find "$V" -maxdepth 1 -type d -name 'server-*' -mtime +8 -print -exec rm -rf {} + 2>/dev/null
  find "$V" -maxdepth 1 -type d \( -name 'pip-audit-*' -o -name 'cfn-lint-*' \) -mtime +30 -print -exec rm -rf {} + 2>/dev/null
  find "$V" -maxdepth 1 -name '.build-*.lock' -mtime +8 -delete 2>/dev/null
fi

# 2. Docker inside Colima — dangling images (the CI job removes its own per-run image on
#    exit; these are what a cancelled build or a hand-run one leaves, ~1.8 GB each),
#    containers exited 7+ days ago, week-old build cache — then TRIM.
#    Colima's data disk is a sparse 100 GB file on the host that grows as Docker writes and
#    never shrinks by itself; fstrim inside the VM punches the freed blocks back out
#    (measured 2026-09-19: host allocation drops to match `df` inside the VM).
if docker info >/dev/null 2>&1; then
  docker image prune -f | tail -1
  docker container prune -f --filter until=168h | tail -1
  docker builder prune -f --filter until=168h 2>/dev/null | tail -1
  colima ssh -- sudo fstrim -v /var/lib/docker 2>/dev/null
  echo "colima data disk on host: $(du -sh "$HOME/.colima/_lima/_disks/colima/datadisk" 2>/dev/null | cut -f1)"
fi

# 3. Claude Code job scratch for jobs idle 14+ days. The job directory itself stays — the
#    job list reads state.json / timeline.jsonl from it; only tmp/ (clones, logs) goes.
for d in "$HOME"/.claude/jobs/*/; do
  [ -d "$d/tmp" ] || continue
  if [ -z "$(find "$d" -maxdepth 0 -mtime -14 2>/dev/null)" ]; then
    rm -rf "$d/tmp"/* "$d/tmp"/.[!.]* 2>/dev/null
  fi
done

# 4. npm cache once it passes 3 GB — skipped if an npm install is running right now.
npm_mb=$(du -sm "$HOME/.npm" 2>/dev/null | cut -f1)
if [ "${npm_mb:-0}" -gt 3072 ] && ! pgrep -qf 'npm (ci|install)'; then
  npm cache clean --force 2>/dev/null && echo "npm cache cleared (${npm_mb} MB)"
fi

# 5. Updater leftovers a week old — ShipIt is the staging dir Squirrel-based apps (Claude
#    Desktop, VS Code) leave behind once an update has applied.
T="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)"
find "$HOME/Library/Caches" -maxdepth 1 -type d -name '*ShipIt*' -mtime +7 -print -exec rm -rf {} + 2>/dev/null
[ -n "$T" ] && find "$T" -maxdepth 1 -type d -name '*ShipIt*' -mtime +7 -print -exec rm -rf {} + 2>/dev/null

# 6. Homebrew: downloads and superseded versions older than a week.
brew cleanup -s --prune=7 2>/dev/null | tail -1

A=$(free_mb)
echo "freed $(( (A-B)/1024 )) GB; free now $(( A/1024 )) GB"
# Left alone on purpose — big, but either the owner's or self-healing:
#   iOS DeviceSupport  Xcode re-copies ~10 GB of symbols the next time it sees the devices
#   vm_bundles         Claude Desktop re-downloads its Cowork VM within days of deletion
#   .colima            trimmed above, not deleted — a live container runtime
#   Autodesk webdeploy Fusion keeps two builds across an update and prunes the old one itself
#   Caches/Google      Chrome's, and the owner asked to keep it
for p in "$HOME/Library/Developer/Xcode/iOS DeviceSupport" "$HOME/Library/Application Support/Claude/vm_bundles" \
         "$HOME/.colima" "$HOME/Library/Application Support/Autodesk/webdeploy" "$HOME/Library/Caches/Google"; do
  [ -e "$p" ] && echo "  left alone: $(du -sh "$p" 2>/dev/null | cut -f1)	$p"
done
if [ "$(( A/1024 ))" -lt 20 ]; then
  osascript -e "display notification \"Only $(( A/1024 )) GB free after the weekly cleanup\" with title \"Disk cleanup\"" 2>/dev/null
fi
echo "===== $(date '+%F %T') done"
