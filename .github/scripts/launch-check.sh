#!/usr/bin/env bash
# The Apple apps' launch smoke test (Apple apps workflow; docs/architecture.md, Testing).
#
#   launch-check.sh boot <iOS|tvOS>     makes and boots a new simulator; prints its UDID
#   launch-check.sh run <udid> <app>    installs and opens the app, and fails unless it starts
#                                       the native engine, is still running 15 s later and
#                                       logged no JavaScript error
#
# `boot` returns once the simulator starts booting; `run` waits for it to finish. The app opens with
# `-SquirmyLaunchCheck` and no server: it stays at its connect screen, starts the engine as its
# first song would, and writes launch-check.json to its documents (runLaunchCheck in
# apps/mobile/src/player/engine/launchCheck.ts). The simulator has no launch watchdog, so an app
# whose engine deadlocks keeps running; the missing file is what fails it.
#
# A Release build doesn't crash on an uncaught JavaScript error: React unmounts the tree and the
# process keeps running with a blank screen. React Native logs the error (with its component stack)
# to the unified log at error level, so any such line from the app also fails the run.
set -euo pipefail

boot() {
  local platform=$1 runtime device_type
  # The newest runtime for the platform, and the newest phone or TV it supports.
  runtime=$(xcrun simctl list runtimes --json | jq -r --arg platform "$platform" \
    '[.runtimes[] | select(.platform == $platform and .isAvailable)] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier // empty')
  if [ -z "$runtime" ]; then
    echo "No $platform simulator runtime is installed." >&2
    xcrun simctl list runtimes >&2
    exit 1
  fi
  local family=iPhone
  [ "$platform" = tvOS ] && family='Apple TV'
  device_type=$(xcrun simctl list runtimes --json | jq -r --arg runtime "$runtime" --arg family "$family" \
    '.runtimes[] | select(.identifier == $runtime) | [.supportedDeviceTypes[] | select(.productFamily == $family)] | last | .identifier // empty')
  if [ -z "$device_type" ]; then
    echo "$runtime supports no $family." >&2
    exit 1
  fi
  echo "Booting a $device_type on $runtime." >&2
  local udid
  udid=$(xcrun simctl create "Squirmy launch check" "$device_type" "$runtime")
  xcrun simctl boot "$udid" >&2
  echo "$udid"
}

run() {
  local udid=$1 app=$2
  local bundle executable pid container marker started reports
  bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
  executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Info.plist")
  reports="$HOME/Library/Logs/DiagnosticReports"
  mkdir -p "$reports"
  # Crash reports of the simulator's apps land on the host; those newer than this are ours.
  local since
  since=$(mktemp)
  new_reports() { find "$reports" -maxdepth 1 -name "$executable*" -newer "$since"; }

  fail() {
    echo "::error title=Launch check::$1"
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
      # Every thread's stack: a deadlock shows as threads waiting on the same lock.
      echo "--- sample of $executable ($pid)"
      sample "$pid" 2 2>/dev/null | sed -n '/^Call graph:/,/^Total number in stack/p' || true
    fi
    local report
    new_reports | while read -r report; do
      echo "--- $report"
      head -c 20000 "$report"
      echo
    done
    echo "--- the app's log"
    xcrun simctl spawn "$udid" log show --last 5m --style compact --predicate "process == \"$executable\"" 2>/dev/null | tail -n 150 || true
    exit 1
  }

  # React Native's console.error and uncaught errors, from this launch only, with their component
  # stacks (continuation lines). Empty when there are none.
  js_errors() {
    local found
    found=$(xcrun simctl spawn "$udid" log show --start "$launched_at" --style compact --predicate \
      "process == \"$executable\" AND subsystem == \"com.facebook.react.log\" AND category == \"javascript\" AND (messageType == error OR messageType == fault)" \
      2>/dev/null || true)
    if grep -qF "[com.facebook.react.log:javascript]" <<< "$found"; then
      sed '/^Timestamp /d' <<< "$found"
    fi
  }

  xcrun simctl bootstatus "$udid" -b
  xcrun simctl install "$udid" "$app"
  launched_at=$(date '+%Y-%m-%d %H:%M:%S')
  pid=$(xcrun simctl launch "$udid" "$bundle" -SquirmyLaunchCheck | awk '{print $NF}')
  # From here: on a runner still busy with a new simulator, `simctl launch` alone can take a minute.
  started=$(date +%s)
  echo "Opened $bundle (pid $pid)."
  container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
  marker="$container/Documents/launch-check.json"

  # An idle runner gets there in a few seconds; iOS runs, still busy with the new simulator's
  # first boot, took 20 to 55 s.
  until [ -f "$marker" ]; do
    kill -0 "$pid" 2>/dev/null || fail "$executable exited before it started the audio engine."
    [ $(($(date +%s) - started)) -lt 180 ] || fail "$executable did not start the audio engine within 180 s: it is hung, probably deadlocked."
    sleep 1
  done
  echo "After $(($(date +%s) - started)) s: $(cat "$marker")"
  jq -e '.engine == "native"' "$marker" > /dev/null || fail "$executable fell back to the classic engine: the native one did not start."

  local wait=$((started + 15 - $(date +%s)))
  if [ "$wait" -gt 0 ]; then sleep "$wait"; fi
  kill -0 "$pid" 2>/dev/null || fail "$executable stopped running within 15 s of launch."
  if [ -n "$(new_reports)" ]; then
    fail "$executable left a crash report."
  fi
  local errors
  errors=$(js_errors)
  if [ -n "$errors" ]; then
    echo "--- JavaScript errors"
    echo "$errors" | head -c 20000
    echo
    fail "$executable logged a JavaScript error at launch."
  fi
  echo "$executable is running $(($(date +%s) - started)) s after launch, on the native engine, with no crash report or JavaScript error."

  xcrun simctl terminate "$udid" "$bundle" || true
  xcrun simctl shutdown "$udid" || true
  xcrun simctl delete "$udid" || true
}

case "${1:-}" in
  boot) boot "$2" ;;
  run) run "$2" "$3" ;;
  *) echo "usage: $0 boot <iOS|tvOS> | run <udid> <app>" >&2; exit 2 ;;
esac
