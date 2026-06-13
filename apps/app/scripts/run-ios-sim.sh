#!/usr/bin/env bash
# Rebuild the web app + the native iOS app and (re)launch it on a simulator.
# Works even after you've deleted the Tentacle app from the simulator — it
# reinstalls every time. No Xcode UI needed.
#
#   ./scripts/run-ios-sim.sh                 # auto-pick a booted sim (boots one if none)
#   ./scripts/run-ios-sim.sh "iPhone 17 Pro" # target a sim by name
#   FRESH=1 ./scripts/run-ios-sim.sh         # uninstall first → true first-time Welcome flow
#
set -euo pipefail
cd "$(dirname "$0")/.."                       # apps/app

BUNDLE_ID="com.tentacle.app"
SCHEME="App"
DD="$(pwd)/ios/DerivedData"

# --- pick a simulator -------------------------------------------------------
NAME="${1:-}"
if [[ -n "$NAME" ]]; then
  UDID="$(xcrun simctl list devices available | grep -F "$NAME (" | head -1 | grep -oE '[0-9A-F-]{36}')"
else
  UDID="$(xcrun simctl list devices | grep -i booted | head -1 | grep -oE '[0-9A-F-]{36}' || true)"
  [[ -z "$UDID" ]] && UDID="$(xcrun simctl list devices available | grep -iE 'iPhone' | head -1 | grep -oE '[0-9A-F-]{36}')"
fi
[[ -z "${UDID:-}" ]] && { echo "No simulator found."; exit 1; }
echo "▶ simulator: $UDID"

open -a Simulator
xcrun simctl boot "$UDID" 2>/dev/null || true   # no-op if already booted

# --- build web → sync into native → build native ----------------------------
echo "▶ building web…"
npm run build >/dev/null
echo "▶ cap copy ios…"
npx cap copy ios >/dev/null
echo "▶ building native app (this can take a minute)…"
xcodebuild -project ios/App/App.xcodeproj -scheme "$SCHEME" -configuration Debug \
  -sdk iphonesimulator -destination "platform=iOS Simulator,id=$UDID" \
  -derivedDataPath "$DD" build >/dev/null
APP="$DD/Build/Products/Debug-iphonesimulator/App.app"

# --- install + launch -------------------------------------------------------
if [[ "${FRESH:-0}" == "1" ]]; then
  echo "▶ FRESH: uninstalling for a clean first-run…"
  xcrun simctl uninstall "$UDID" "$BUNDLE_ID" 2>/dev/null || true
fi
echo "▶ installing + launching…"
xcrun simctl install "$UDID" "$APP"
xcrun simctl launch "$UDID" "$BUNDLE_ID"
echo "✔ Tentacle is running on the simulator."
