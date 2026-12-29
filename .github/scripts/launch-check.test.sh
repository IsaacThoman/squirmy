#!/usr/bin/env bash
# Unit tests for .github/scripts/launch-check.sh using a stubbed xcrun binary.
# Never interacts with any real local simulator or device.
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
launch_check="$script_dir/launch-check.sh"

tmp=$(mktemp -d)
cleanup() {
  if [ -f "$tmp/app.pid" ]; then
    kill "$(cat "$tmp/app.pid")" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# Stub xcrun so zero real simctl commands ever execute.
cat > "$tmp/xcrun" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$MOCK_LOG"

case "${1:-}:${2:-}:${3:-}" in
  simctl:list:runtimes)
    cat <<'JSON'
{
  "runtimes": [
    {
      "identifier": "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
      "platform": "iOS",
      "version": "26.4",
      "isAvailable": true,
      "supportedDeviceTypes": [
        {"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17", "productFamily": "iPhone"}
      ]
    },
    {
      "identifier": "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
      "platform": "iOS",
      "version": "27.2",
      "isAvailable": true,
      "supportedDeviceTypes": [
        {"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd", "productFamily": "iPhone"},
        {"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16", "productFamily": "iPhone"},
        {"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-11", "productFamily": "iPhone"}
      ]
    }
  ]
}
JSON
    ;;
  simctl:list:devices)
    cat "$MOCK_DEVICES_JSON"
    ;;
  simctl:create:*)
    echo "CREATED-UDID-1111"
    ;;
  simctl:boot:*)
    ;;
  simctl:bootstatus:*)
    : > "$MOCK_BOOTED_FILE"
    ;;
  simctl:terminate:*)
    if [ -f "$MOCK_PID_FILE" ]; then
      kill "$(cat "$MOCK_PID_FILE")" 2>/dev/null || true
      rm -f "$MOCK_PID_FILE"
    fi
    ;;
  simctl:uninstall:*|simctl:install:*|simctl:shutdown:*|simctl:delete:*)
    ;;
  simctl:get_app_container:*)
    echo "$MOCK_CONTAINER"
    ;;
  simctl:launch:*)
    if [ "${MOCK_REQUIRE_BOOTSTATUS:-0}" = "1" ] && [ ! -f "$MOCK_BOOTED_FILE" ]; then
      echo "FBSOpenApplicationServiceErrorDomain: SpringBoard not ready" >&2
      exit 1
    fi
    mkdir -p "$MOCK_CONTAINER/Documents"
    printf '{"engine":"native","state":"idle"}\n' > "$MOCK_CONTAINER/Documents/launch-check.json"
    /bin/sleep 30 >/dev/null 2>&1 </dev/null &
    pid=$!
    echo "$pid" > "$MOCK_PID_FILE"
    echo "com.example.app: $pid"
    ;;
  simctl:spawn:*)
    # Even if launchd_sim responds early to /usr/bin/true, launch-check.sh must not
    # rely on spawn readiness when bootstatus -b has not been completed.
    if [ "${4:-}" = "/usr/bin/true" ]; then
      exit 0
    fi
    ;;
  *)
    ;;
esac
MOCK
chmod +x "$tmp/xcrun"

# Stub sleep so the 15s runtime wait completes quickly in unit tests while still
# exercising the exact control flow.
cat > "$tmp/sleep" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
chmod +x "$tmp/sleep"

# Create a minimal fake .app bundle with Info.plist for run()/clip() tests.
fake_app="$tmp/Squirmy.app"
mkdir -p "$fake_app"
cat > "$fake_app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.isaacthoman.squirmy</string>
  <key>CFBundleExecutable</key>
  <string>Squirmy</string>
</dict>
</plist>
PLIST
touch "$fake_app/Squirmy"
chmod +x "$fake_app/Squirmy"

export PATH="$tmp:$PATH"
export MOCK_DEVICES_JSON="$tmp/devices.json"
export MOCK_CONTAINER="$tmp/container"
export MOCK_BOOTED_FILE="$tmp/booted"
export MOCK_PID_FILE="$tmp/app.pid"
export HOME="$tmp/home"
mkdir -p "$HOME/Library/Logs/DiagnosticReports"

assert_eq() {
  local got=$1 want=$2 msg=$3
  if [ "$got" != "$want" ]; then
    echo "FAIL: $msg (got='$got', want='$want')" >&2
    exit 1
  fi
}

write_default_devices() {
  cat > "$MOCK_DEVICES_JSON" <<'JSON'
{
  "devices": {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [
      {"udid": "OLD-RT-UDID", "name": "iPhone 17", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17"}
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      {"udid": "PRE-IPHONE16", "name": "iPhone 16", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16"},
      {"udid": "PRE-IPHONE11", "name": "iPhone 11", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-11"},
      {"udid": "CREATED-UDID-1111", "name": "Squirmy launch check", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-11"}
    ]
  }
}
JSON
}

# 1. Local developer Mac (no CI env) -> MUST create a new simulator
write_default_devices
MOCK_LOG="$tmp/t1.log"
udid=$(env -u GITHUB_ACTIONS -u RUNNER_ENVIRONMENT -u SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM MOCK_LOG="$MOCK_LOG" MOCK_DEVICES_JSON="$MOCK_DEVICES_JSON" PATH="$PATH" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid" "CREATED-UDID-1111" "local Mac must create simulator"
grep -q "simctl create Squirmy launch check com.apple.CoreSimulator.SimDeviceType.iPhone-11 com.apple.CoreSimulator.SimRuntime.iOS-27-2" "$MOCK_LOG"

# 2. Self-hosted runner even with opt-in -> MUST create
MOCK_LOG="$tmp/t2.log"
udid=$(GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=self-hosted SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid" "CREATED-UDID-1111" "self-hosted runner must create simulator"

# 3. GitHub-hosted WITHOUT opt-in -> MUST create
MOCK_LOG="$tmp/t3.log"
udid=$(env -u SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted MOCK_LOG="$MOCK_LOG" MOCK_DEVICES_JSON="$MOCK_DEVICES_JSON" PATH="$PATH" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid" "CREATED-UDID-1111" "hosted without opt-in must create simulator"

# 4. GitHub-hosted WITH opt-in & exact model present -> reuses exact model
MOCK_LOG="$tmp/t4.log"
udid=$(GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid" "PRE-IPHONE11" "hosted with exact model must reuse PRE-IPHONE11"
! grep -q "simctl create" "$MOCK_LOG"

# 5. Deterministic fallback order independent of .devices[$runtime] list order
#    supportedDeviceTypes order is [iPhone-SE-3rd (0), iPhone-16 (1), iPhone-11 (2)] -> must pick iPhone-16 in both orders!
cat > "$MOCK_DEVICES_JSON" <<'JSON'
{
  "devices": {
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      {"udid": "PRE-IPHONE16", "name": "iPhone 16", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16"},
      {"udid": "PRE-SE3", "name": "iPhone SE (3rd generation)", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd"}
    ]
  }
}
JSON
MOCK_LOG="$tmp/t5a.log"
udid_a=$(GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid_a" "PRE-IPHONE16" "fallback order A must pick highest supported index (iPhone 16)"

cat > "$MOCK_DEVICES_JSON" <<'JSON'
{
  "devices": {
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      {"udid": "PRE-SE3", "name": "iPhone SE (3rd generation)", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd"},
      {"udid": "PRE-IPHONE16", "name": "iPhone 16", "state": "Shutdown", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16"}
    ]
  }
}
JSON
MOCK_LOG="$tmp/t5b.log"
udid_b=$(GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid_b" "PRE-IPHONE16" "fallback order B must also pick highest supported index (iPhone 16)"

# 6. Only Booted devices on target runtime -> falls back to simctl create (clean state)
cat > "$MOCK_DEVICES_JSON" <<'JSON'
{
  "devices": {
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      {"udid": "BOOTED-16", "name": "iPhone 16", "state": "Booted", "isAvailable": true, "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16"}
    ]
  }
}
JSON
MOCK_LOG="$tmp/t6.log"
udid=$(GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted SQUIRMY_LAUNCH_CHECK_REUSE_HOSTED_SIM=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" boot iOS 2>/dev/null)
assert_eq "$udid" "CREATED-UDID-1111" "booted devices must not be reused"

# 7. Half-boot safety: run() MUST call bootstatus -b before launch (even when spawn /usr/bin/true returns 0)
#    and MUST delete ephemeral created simulators but NOT pre-provisioned ones.
write_default_devices
rm -f "$MOCK_BOOTED_FILE"
MOCK_LOG="$tmp/t7_pre.log"
MOCK_REQUIRE_BOOTSTATUS=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" run PRE-IPHONE11 "$fake_app" >/dev/null
grep -q "simctl bootstatus PRE-IPHONE11 -b" "$MOCK_LOG"
! grep -q "simctl delete PRE-IPHONE11" "$MOCK_LOG"

rm -f "$MOCK_BOOTED_FILE"
MOCK_LOG="$tmp/t7_ephemeral.log"
MOCK_REQUIRE_BOOTSTATUS=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" run CREATED-UDID-1111 "$fake_app" >/dev/null
grep -q "simctl bootstatus CREATED-UDID-1111 -b" "$MOCK_LOG"
grep -q "simctl delete CREATED-UDID-1111" "$MOCK_LOG"

# 8. Verified booted UDID marker: exact match skips duplicate bootstatus -b; mismatched UDID still waits.
rm -f "$MOCK_BOOTED_FILE"
MOCK_LOG="$tmp/t8_match.log"
SQUIRMY_LAUNCH_CHECK_BOOTED_UDID=PRE-IPHONE11 MOCK_REQUIRE_BOOTSTATUS=0 MOCK_LOG="$MOCK_LOG" bash "$launch_check" run PRE-IPHONE11 "$fake_app" >/dev/null
! grep -q "simctl bootstatus" "$MOCK_LOG"

rm -f "$MOCK_BOOTED_FILE"
MOCK_LOG="$tmp/t8_mismatch.log"
SQUIRMY_LAUNCH_CHECK_BOOTED_UDID=DIFFERENT-UDID MOCK_REQUIRE_BOOTSTATUS=1 MOCK_LOG="$MOCK_LOG" bash "$launch_check" run PRE-IPHONE11 "$fake_app" >/dev/null
grep -q "simctl bootstatus PRE-IPHONE11 -b" "$MOCK_LOG"

echo "PASS: all 8 launch-check.sh stub unit tests passed."
