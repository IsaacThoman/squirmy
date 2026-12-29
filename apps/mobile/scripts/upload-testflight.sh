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

resolve_and_check_cas_path() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");

    function canonicalize(input, depth = 0) {
      if (depth > 40) {
        throw new Error(`Too many levels of symbolic links while resolving ${input}`);
      }
      const abs = path.isAbsolute(input) ? input : path.resolve(input);
      const root = path.parse(abs).root;
      const parts = abs.slice(root.length).split(path.sep).filter(Boolean);
      let current = fs.existsSync(root) ? fs.realpathSync(root) : root;
      let existing = true;

      for (const part of parts) {
        if (part === ".") continue;
        if (part === "..") {
          current = path.dirname(current);
          existing = fs.existsSync(current);
          continue;
        }
        const next = path.join(current, part);
        if (existing) {
          let stat = null;
          try {
            stat = fs.lstatSync(next);
          } catch {
            stat = null;
          }
          if (stat && stat.isSymbolicLink()) {
            const target = fs.readlinkSync(next);
            const resolvedTarget = path.isAbsolute(target) ? target : path.resolve(current, target);
            current = canonicalize(resolvedTarget, depth + 1);
            existing = fs.existsSync(current);
            continue;
          }
          if (stat) {
            current = fs.realpathSync(next);
            continue;
          }
          existing = false;
        }
        current = next;
      }
      return current;
    }

    function overlaps(a, b) {
      if (a === b) return true;
      const aPrefix = a === "/" ? "/" : `${a}/`;
      const bPrefix = b === "/" ? "/" : `${b}/`;
      return a.startsWith(bPrefix) || b.startsWith(aPrefix);
    }

    const cas = canonicalize(process.argv[1]);
    for (const protectedPath of process.argv.slice(2)) {
      if (!protectedPath) continue;
      const resolvedProtected = canonicalize(protectedPath);
      if (overlaps(cas, resolvedProtected)) {
        console.error(`SQUIRMY_XCODE_CAS_PATH (${cas}) must not overlap ${resolvedProtected}.`);
        process.exit(1);
      }
    }
    process.stdout.write(cas);
  ' "$@"
}

cas_mode=disabled
cas_path=""
cas_args=()
if [[ -n "${SQUIRMY_XCODE_CAS_PATH:-}" ]]; then
  if [[ -n "${SQUIRMY_XCODE_CAS_LIMIT_SIZE:-}" ]]; then
    if [[ ! "${SQUIRMY_XCODE_CAS_LIMIT_SIZE}" =~ ^[1-9][0-9]*[KMG]?$ ]]; then
      echo "Invalid SQUIRMY_XCODE_CAS_LIMIT_SIZE (expected positive integer with optional uppercase K/M/G suffix): ${SQUIRMY_XCODE_CAS_LIMIT_SIZE}" >&2
      exit 1
    fi
  fi
  cas_path="$(resolve_and_check_cas_path "${SQUIRMY_XCODE_CAS_PATH}" "${RUNNER_TEMP:?}")"
  cas_mode=enabled
  cas_args=(
    COMPILATION_CACHE_ENABLE_CACHING=YES
    "COMPILATION_CACHE_CAS_PATH=${cas_path}"
    SWIFT_ENABLE_PREFIX_MAPPING=YES
    SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=YES
    CLANG_ENABLE_PREFIX_MAPPING=YES
    CLANG_ENABLE_PROJECT_PREFIX_MAPPING=YES
  )
  if [[ -n "${SQUIRMY_XCODE_CAS_LIMIT_SIZE:-}" ]]; then
    cas_args+=("COMPILATION_CACHE_LIMIT_SIZE=${SQUIRMY_XCODE_CAS_LIMIT_SIZE}")
  fi
fi

signing_dir="$(mktemp -d "${RUNNER_TEMP:?}/squirmy-testflight.XXXXXX")"
key_path="$signing_dir/AuthKey.p8"
certificate_path="$signing_dir/signing.p12"
keychain_path="$signing_dir/signing.keychain-db"
trap 'security delete-keychain "$keychain_path" >/dev/null 2>&1 || true; rm -rf "$signing_dir"' EXIT

if [[ "$cas_mode" == enabled ]]; then
  cas_path="$(resolve_and_check_cas_path "${cas_path}" "${RUNNER_TEMP}" "${signing_dir}")"
  mkdir -p "${cas_path}"
fi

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
profile_folder="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
started="$signing_dir/started"
touch "$started"

script_start=$SECONDS
archive_sec=0
profile_fetch_sec=""
archive_retry_sec=""
export_sec=""

log_timing() {
  local status=$1 total_sec=$((SECONDS - script_start))
  local line="TestFlight timing ($platform, $status): cas=$cas_mode archive=${archive_sec}s"
  if [[ -n "$profile_fetch_sec" ]]; then
    line="$line profile_fetch=${profile_fetch_sec}s"
  fi
  if [[ -n "$archive_retry_sec" ]]; then
    line="$line retry=${archive_retry_sec}s"
  fi
  if [[ -n "$export_sec" ]]; then
    line="$line export=${export_sec}s"
  fi
  echo "$line total=${total_sec}s"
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
    ${cas_args[@]+"${cas_args[@]}"} \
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

echo "Archiving Squirmy for $platform $SQUIRMY_IOS_VERSION ($SQUIRMY_IOS_BUILD_NUMBER, cas=$cas_mode)."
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
if ! xcodebuild \
  -exportArchive \
  -archivePath "$archive_path" \
  -exportOptionsPlist "$export_options_path" \
  "${authentication[@]}"; then
  export_sec=$((SECONDS - export_start))
  describe_profiles
  log_timing export-failed
  exit 1
fi
export_sec=$((SECONDS - export_start))
log_timing success
