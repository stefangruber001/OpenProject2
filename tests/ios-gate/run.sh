#!/usr/bin/env bash
# =============================================================================
# The iOS simulator gate: a fresh install, a cold launch, every tab — on the
# newest iOS this Xcode can run, on App Review's own two devices.
#
#   MODE=selftest|baseline MIN_IOS=26 WANT_IOS=27 OUT=gate-out \
#     tests/ios-gate/run.sh path/to/CaneiSubirats.app
#
# WHY. 1.1 (15) and 1.1 (16) were both rejected because every tab was blank —
# on iPadOS 27.0 and iOS 27.0, a system this app had never been launched on.
# Nothing here had looked at a real screen on a real (simulated) device since
# July, and what did run would have passed on a blank screen.
#
# selftest  The app is launched with `-CaneiSelfTest`: it selects each tab the
#           way a tap does, waits for the page (or an error, or 25 s), records
#           what the page holds, saves a snapshot, and drops a marker. This
#           script photographs the whole screen at each marker — what a
#           reviewer sees, overlays and all. tests/ios-gate/check.py judges.
# baseline  For builds that predate the self-test: cold launch, wait 30 s,
#           photograph the first tab. Answers one question — does this build
#           draw anything at all on this system?
#
# A brand-new simulator per device, every run: no cookies, no cache, no
# remembered role. That IS the reviewer's device.
#
# macOS's /bin/bash is 3.2 — no associative arrays, no mapfile, on purpose.
# =============================================================================
set -euo pipefail

APP="${1:?usage: run.sh path/to/CaneiSubirats.app}"
MODE="${MODE:-selftest}"
# MIN_IOS is the floor: below it the gate fails. WANT_IOS is what App Review
# runs; a gate that can only reach an older system says so, loudly, on every
# run. On 1 Dec 2026 GitHub's newest macOS image carries Xcode 26.6, whose
# newest simulator is iOS 26.5 — there is no iOS 27 simulator to be had there.
MIN_IOS="${MIN_IOS:-26}"
WANT_IOS="${WANT_IOS:-27}"
OUT="${OUT:-gate-out}"
BUNDLE="com.caneisubirats.erp"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"

[ -d "$APP" ] || { echo "::error::No app bundle at «$APP»"; exit 1; }
case "$MODE" in selftest | baseline) ;; *) echo "::error::MODE must be selftest or baseline"; exit 1 ;; esac

runtimes_json() { xcrun simctl list runtimes -j; }

RUNTIME="$(runtimes_json | python3 "$HERE/simpick.py" runtime "$MIN_IOS")"
if [ -z "$RUNTIME" ]; then
  echo "No iOS ${MIN_IOS}+ simulator runtime installed — asking this Xcode for its own."
  xcodebuild -downloadPlatform iOS || true
  RUNTIME="$(runtimes_json | python3 "$HERE/simpick.py" runtime "$MIN_IOS")"
fi
if [ -z "$RUNTIME" ]; then
  echo "::error::No iOS ${MIN_IOS}+ simulator runtime is available with $(xcodebuild -version | head -1). App Review tests on the newest iOS; a green result on an older one proves nothing."
  xcrun simctl list runtimes
  exit 1
fi
echo "Runtime: $RUNTIME"
printf '%s\n' "$RUNTIME" >"$OUT/runtime.txt"
HAVE_MAJOR="$(printf '%s' "$RUNTIME" | sed -n 's/.*iOS-\([0-9]*\)-.*/\1/p')"
if [ -n "$HAVE_MAJOR" ] && [ "$HAVE_MAJOR" -lt "$WANT_IOS" ]; then
  echo "::warning::App Review runs iOS ${WANT_IOS}; the newest simulator with $(xcodebuild -version | head -1) is iOS ${HAVE_MAJOR}. This gate proves the app on iOS ${HAVE_MAJOR}, not on iOS ${WANT_IOS}."
  printf 'iOS %s wanted, iOS %s tested\n' "$WANT_IOS" "$HAVE_MAJOR" >"$OUT/runtime-gap.txt"
fi

# The app's own trace, plus what WebKit's networking process says about the
# connections it makes — where an HTTP/3 attempt would show.
LOG_PREDICATE='subsystem == "com.caneisubirats.erp" OR (process BEGINSWITH "com.apple.WebKit.Networking" AND (subsystem BEGINSWITH "com.apple.network" OR subsystem BEGINSWITH "com.apple.CFNetwork"))'

shoot_markers() {
  # $1 udid, $2 self-test dir, $3 family
  for marker in "$2"/*.ready; do
    [ -e "$marker" ] || continue
    name="$(basename "$marker" .ready)"
    [ -f "$OUT/$3-$name.png" ] ||
      xcrun simctl io "$1" screenshot "$OUT/$3-$name.png" >/dev/null 2>&1 || true
  done
}

run_device() {
  family="$1"
  type="$(runtimes_json | python3 "$HERE/simpick.py" device "$RUNTIME" "$family")"
  if [ -z "$type" ]; then
    echo "::error::No $family device type ships with $RUNTIME"
    return 1
  fi
  udid="$(xcrun simctl create "gate-$family" "$type" "$RUNTIME")"
  echo
  echo "== $family: $type  ($udid)"
  printf '%s\n' "${type##*.}" >"$OUT/$family-device.txt"

  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl install "$udid" "$APP"

  started="$(date +%s)"
  xcrun simctl launch "$udid" "$BUNDLE" -CaneiSelfTest YES

  if [ "$MODE" = baseline ]; then
    sleep 30
    xcrun simctl io "$udid" screenshot "$OUT/$family-01-baseline.png" >/dev/null
  else
    data="$(xcrun simctl get_app_container "$udid" "$BUNDLE" data)"
    dir="$data/Documents/selftest"
    # Six tabs at up to ~30 s each, plus the dwell the app leaves for these
    # screenshots. Bounded, so a wedged app fails the gate instead of the job.
    deadline=$((started + 300))
    while [ ! -f "$dir/done" ] && [ "$(date +%s)" -lt "$deadline" ]; do
      shoot_markers "$udid" "$dir" "$family"
      sleep 0.5
    done
    shoot_markers "$udid" "$dir" "$family"
    mkdir -p "$OUT/$family-selftest"
    cp "$dir"/* "$OUT/$family-selftest/" 2>/dev/null || true
    [ -f "$dir/done" ] || echo "::error::$family: the self-test did not finish within 300 s"
  fi

  # One more full-screen picture of wherever the app ended up.
  xcrun simctl io "$udid" screenshot "$OUT/$family-zz-final.png" >/dev/null 2>&1 || true
  xcrun simctl spawn "$udid" log show --last 15m --info --style compact \
    --predicate "$LOG_PREDICATE" >"$OUT/$family-log.txt" 2>&1 || true
  xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
  xcrun simctl delete "$udid" >/dev/null 2>&1 || true
}

status=0
run_device iphone || status=1
run_device ipad || status=1
exit "$status"
