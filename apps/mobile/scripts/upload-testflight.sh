#!/usr/bin/env bash
set -euo pipefail
umask 077

case "${1:-ios}" in
  ios) platform=iOS ;;
  tvos) platform=tvOS; export EXPO_TV=1 ;;
  *) echo 'Usage: upload-testflight.sh [ios|tvos]' >&2; exit 2 ;;
esac

for variable in \
  APPLE_TEAM_ID \
  APP_STORE_CONNECT_API_ISSUER_ID \
  APP_STORE_CONNECT_API_KEY_ID \
  APP_STORE_CONNECT_API_PRIVATE_KEY \
  IOS_DEVELOPMENT_CERTIFICATE_P12_BASE64 \
  IOS_DEVELOPMENT_CERTIFICATE_PASSWORD \
  SQUIRMY_IOS_VERSION \
  SQUIRMY_IOS_BUILD_NUMBER; do
  if [[ -z "${!variable:-}" ]]; then
    echo "Missing $variable for the TestFlight upload." >&2
    exit 1
  fi
done

# One project folder serves both apps, so make sure prebuild made the one asked for: the TV
# project needs EXPO_TV=1 at prebuild, and an iOS one must not have it.
if grep -q '^platform :tvos' ios/Podfile; then prebuilt=tvOS; else prebuilt=iOS; fi
if [[ "$prebuilt" != "$platform" ]]; then
  echo "ios/ holds the $prebuilt project; run prebuild again$([[ $platform == tvOS ]] && echo ' with EXPO_TV=1' || echo ' without EXPO_TV') before uploading $platform." >&2
  exit 1
fi

signing_dir="$(mktemp -d "${RUNNER_TEMP:?}/squirmy-testflight.XXXXXX")"
key_path="$signing_dir/AuthKey.p8"
certificate_path="$signing_dir/signing.p12"
keychain_path="$signing_dir/signing.keychain-db"
trap 'security delete-keychain "$keychain_path" >/dev/null 2>&1 || true; rm -rf "$signing_dir"' EXIT
keychain_password="$(openssl rand -base64 32)"

printf '%s' "$APP_STORE_CONNECT_API_PRIVATE_KEY" > "$key_path"
printf '%s' "$IOS_DEVELOPMENT_CERTIFICATE_P12_BASE64" | base64 --decode > "$certificate_path"
unset APP_STORE_CONNECT_API_PRIVATE_KEY IOS_DEVELOPMENT_CERTIFICATE_P12_BASE64

# The development identity signs the archive. Automatic export signing uses Apple's
# cloud-managed distribution certificate.
security create-keychain -p "$keychain_password" "$keychain_path"
security set-keychain-settings -lut 3600 "$keychain_path"
security unlock-keychain -p "$keychain_password" "$keychain_path"
security import "$certificate_path" -k "$keychain_path" -P "$IOS_DEVELOPMENT_CERTIFICATE_PASSWORD" -A -t cert -f pkcs12
rm "$certificate_path"
unset IOS_DEVELOPMENT_CERTIFICATE_PASSWORD
if ! security find-identity -v -p codesigning "$keychain_path" | grep -q 'Apple Development'; then
  echo "The PKCS#12 must contain a valid Apple Development certificate and its private key." >&2
  exit 1
fi
security set-key-partition-list -S apple-tool:,apple: -k "$keychain_password" "$keychain_path" >/dev/null
security list-keychains -d user -s "$keychain_path"
security default-keychain -d user -s "$keychain_path"

authentication=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$key_path"
  -authenticationKeyID "$APP_STORE_CONNECT_API_KEY_ID"
  -authenticationKeyIssuerID "$APP_STORE_CONNECT_API_ISSUER_ID"
)
archive_path="$RUNNER_TEMP/Squirmy-$platform.xcarchive"
export_options_path="$signing_dir/ExportOptions.plist"
plistbuddy="${PLISTBUDDY:-/usr/libexec/PlistBuddy}"

archive_log="$signing_dir/archive.log"
export_log="$signing_dir/export.log"
profile_folder="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
started="$signing_dir/started"
touch "$started"

script_start=$SECONDS
archive_sec=0
profile_fetch_sec=""
archive_retry_sec=""
export_sec=""
export_retry_sec=""
export_status=0
export_tee_status=0

log_timing() {
  local status=$1 total_sec=$((SECONDS - script_start))
  local line="TestFlight timing ($platform, $status): archive=${archive_sec}s"
  if [[ -n "$profile_fetch_sec" ]]; then
    line="$line profile_fetch=${profile_fetch_sec}s"
  fi
  if [[ -n "$archive_retry_sec" ]]; then
    line="$line retry=${archive_retry_sec}s"
  fi
  if [[ -n "$export_sec" ]]; then
    line="$line export=${export_sec}s"
  fi
  if [[ -n "$export_retry_sec" ]]; then
    line="$line export_retry=${export_retry_sec}s"
  fi
  line="$line total=${total_sec}s"
  echo "$line"
  echo "::notice::$line"
}

export_archive() {
  local pipe_status=()
  rm -f "$export_log"
  if xcodebuild \
    -exportArchive \
    -archivePath "$archive_path" \
    -exportOptionsPlist "$export_options_path" \
    "${authentication[@]}" 2>&1 | tee "$export_log"; then
    pipe_status=("${PIPESTATUS[@]}")
  else
    pipe_status=("${PIPESTATUS[@]}")
  fi
  export_status="${pipe_status[0]:-1}"
  export_tee_status="${pipe_status[1]:-1}"
  [[ "$export_status" -eq 0 && "$export_tee_status" -eq 0 ]]
}

# Fail-closed check for a transient iOS pre-upload provisioning drop during -exportArchive.
# Retries are allowed only when the captured export log is small, NUL-free, complete, and
# contains nothing beyond at most one standard IDEDistribution log-bundle announcement,
# one lost network connection, one EXPORT FAILED banner, and one paired missing iOS App
# Store provisioning profile diagnostic (in any stdout/stderr order).
can_retry_transient_ios_export_failure() {
  local line bundle_notice_count=0 network_lost_count=0 export_failed_count=0
  local missing_count=0 couldnt_find_count=0 missing_id="" couldnt_find_id=""
  local ws_re bundle_re no_profiles_re couldnt_find_re

  [[ "$platform" == "iOS" ]] || return 1
  [[ "$export_status" -ge 1 && "$export_status" -le 125 && "$export_tee_status" -eq 0 ]] || return 1
  [[ -d "$archive_path" && -f "$archive_path/Info.plist" ]] || return 1
  (( SECONDS - script_start < 2400 )) || return 1
  [[ -f "$export_log" && -r "$export_log" && -s "$export_log" ]] || return 1
  # Reject NUL bytes and logs >= 8192 bytes before line-by-line inspection.
  if LC_ALL=C IFS= read -r -n 8192 -d '' line < "$export_log"; then
    return 1
  fi

  ws_re='^[[:space:]]*$'
  bundle_re='^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?([+-][0-9]{4})? xcodebuild\[[0-9]+:[0-9a-fA-Fx]+\] \[MT\] IDEDistribution: -\[IDEDistributionLogging _createLoggingBundleAtPath:\]: Created bundle at path ("[^"[:cntrl:]]+\.xcdistributionlogs"|'\''[^'\''[:cntrl:]]+\.xcdistributionlogs'\'')\.$'
  no_profiles_re="^error: exportArchive No profiles for '([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)' were found$"
  couldnt_find_re="^  Xcode couldn't find any iOS App Store provisioning profiles matching '([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)'\.$"

  while true; do
    if IFS= read -r line; then
      :
    elif [[ -n "$line" ]]; then
      # Unterminated trailing line indicates a truncated log; fail closed.
      return 1
    else
      break
    fi

    line="${line%$'\r'}"
    if [[ "$line" =~ $ws_re ]]; then
      continue
    elif [[ "$line" == "error: exportArchive The network connection was lost." ]]; then
      network_lost_count=$((network_lost_count + 1))
    elif [[ "$line" == "** EXPORT FAILED **" ]]; then
      export_failed_count=$((export_failed_count + 1))
    elif [[ "$line" =~ $no_profiles_re ]]; then
      missing_count=$((missing_count + 1))
      missing_id="${BASH_REMATCH[1]}"
    elif [[ "$line" =~ $couldnt_find_re ]]; then
      couldnt_find_count=$((couldnt_find_count + 1))
      couldnt_find_id="${BASH_REMATCH[1]}"
    elif [[ "$line" =~ $bundle_re ]]; then
      bundle_notice_count=$((bundle_notice_count + 1))
    else
      return 1
    fi
  done < "$export_log"

  [[ "$bundle_notice_count" -le 1 ]] || return 1
  [[ "$network_lost_count" -eq 1 ]] || return 1
  [[ "$export_failed_count" -eq 1 ]] || return 1
  [[ "$missing_count" -eq 1 && "$couldnt_find_count" -eq 1 && "$missing_id" == "$couldnt_find_id" ]]
}

archive() {
  xcodebuild \
    -workspace ios/Squirmy.xcworkspace \
    -scheme Squirmy \
    -configuration Release \
    -destination "generic/platform=$platform" \
    -archivePath "$archive_path" \
    "${authentication[@]}" \
    DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
    CODE_SIGN_STYLE=Automatic \
    MARKETING_VERSION="$SQUIRMY_IOS_VERSION" \
    CURRENT_PROJECT_VERSION="$SQUIRMY_IOS_BUILD_NUMBER" \
    archive 2>&1 | tee "$archive_log"
}

# Names, app IDs and platforms of the profiles on disk, for signing failures. Logs are public, so
# no devices or certificates.
describe_profiles() {
  local file profile="$signing_dir/profile.plist"
  echo "Provisioning profiles on disk:"
  while IFS= read -r file; do
    security cms -D -i "$file" > "$profile" 2>/dev/null || { echo "  $file (unreadable)"; continue; }
    echo "  $file: $(plutil -extract Name raw -o - "$profile"), $(plutil -extract Entitlements.application-identifier raw -o - "$profile"), $(plutil -extract Platform json -o - "$profile")"
  done < <(find "$HOME/Library" -name '*.mobileprovision' -newer "$started" -not -path '*/DerivedData/*' 2>/dev/null)
}

echo "Archiving Squirmy for $platform $SQUIRMY_IOS_VERSION ($SQUIRMY_IOS_BUILD_NUMBER)."
archive_start=$SECONDS
if ! archive; then
  archive_sec=$((SECONDS - archive_start))
  describe_profiles
  # Automatic signing can name a profile for the watch targets that it never writes to disk
  # ("Build input file cannot be found: …/<uuid>.mobileprovision"). Fetch those and try once more.
  missing=()
  while IFS= read -r uuid; do missing+=("$uuid"); done < <(grep -oE "Build input file cannot be found: '[^']*\.mobileprovision'" "$archive_log" | grep -oE '[0-9A-Fa-f]{8}-[0-9A-Fa-f-]{27}' | sort -u)
  if [[ ${#missing[@]} -eq 0 ]]; then
    log_timing archive-failed
    exit 1
  fi
  echo "Xcode did not save profile(s) ${missing[*]}; fetching them from App Store Connect."
  fetch_start=$SECONDS
  APP_STORE_CONNECT_API_KEY_PATH="$key_path" \
    APP_STORE_CONNECT_API_KEY_ID="$APP_STORE_CONNECT_API_KEY_ID" \
    APP_STORE_CONNECT_API_ISSUER_ID="$APP_STORE_CONNECT_API_ISSUER_ID" \
    node scripts/fetch-profiles.mjs "$profile_folder" "${missing[@]}" || true
  profile_fetch_sec=$((SECONDS - fetch_start))
  describe_profiles
  echo "Archiving again."
  retry_start=$SECONDS
  if ! archive; then
    archive_retry_sec=$((SECONDS - retry_start))
    describe_profiles
    log_timing archive-retry-failed
    exit 1
  fi
  archive_retry_sec=$((SECONDS - retry_start))
else
  archive_sec=$((SECONDS - archive_start))
fi
describe_profiles

"$plistbuddy" -c 'Add :method string app-store-connect' "$export_options_path"
"$plistbuddy" -c 'Add :destination string upload' "$export_options_path"
"$plistbuddy" -c 'Add :signingStyle string automatic' "$export_options_path"
"$plistbuddy" -c "Add :teamID string $APPLE_TEAM_ID" "$export_options_path"
"$plistbuddy" -c 'Add :manageAppVersionAndBuildNumber bool false' "$export_options_path"

export_start=$SECONDS
if ! export_archive; then
  export_sec=$((SECONDS - export_start))
  describe_profiles
  if ! can_retry_transient_ios_export_failure; then
    log_timing export-failed
    exit 1
  fi
  echo "Export failed during pre-upload iOS provisioning after a lost network connection; retrying export once with the existing archive."
  sleep 15
  export_retry_start=$SECONDS
  if ! export_archive; then
    export_retry_sec=$((SECONDS - export_retry_start))
    describe_profiles
    log_timing export-retry-failed
    exit 1
  fi
  export_retry_sec=$((SECONDS - export_retry_start))
else
  export_sec=$((SECONDS - export_start))
fi
log_timing success
