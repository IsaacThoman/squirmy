#!/usr/bin/env bash
# Builds Squirmy Server.app and packages it into a macOS .dmg installer.
# Optionally signs with Developer ID Application and notarizes via notarytool.
#
# Usage:
#   bash packaging/macos/build-dmg.sh \
#     --binary <path/to/squirmy-tray> \
#     --runtime <path/to/runtime-dir> \
#     --version <semver> \
#     --arch <arm64|x64> \
#     --out <output-dir> \
#     [--icon <path/to/icon-512.png>]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

BINARY=""
RUNTIME_DIR=""
VERSION="0.0.0"
ARCH="$(uname -m)"
OUT_DIR=""
ICON_PNG="${REPO_ROOT}/apps/web/public/icon-512.png"
PHASE="all"
CUSTOM_WORK_DIR=""

usage() {
  cat <<EOF
Usage:
  $(basename "$0") --binary <squirmy-tray> --runtime <runtime-dir> --version <ver> --arch <arm64|x64> --out <dir> [--icon <png>] [--phase <all|sign-app|notarize-app|package-dmg|notarize-dmg|finish-dmg>] [--work-dir <dir>]

Optional signing & notarization environment variables:
  APPLE_DEVELOPER_ID_APP            Developer ID Application signing identity (auto-detected from keychain if unset)
  SIGNING_KEYCHAIN                  Optional keychain path to search and pass to codesign
  SQUIRMY_SIGN_MACOS                Set to 1 to require code signing, or 0 to force an unsigned build
  SQUIRMY_NOTARIZE_MACOS            Set to 1 to require Apple notarization and stapling
  APPLE_API_KEY_PATH                Path to App Store Connect API .p8 key file
  APP_STORE_CONNECT_API_KEY_ID      App Store Connect API key ID (or legacy APPLE_NOTARY_KEY_ID)
  APP_STORE_CONNECT_API_ISSUER_ID   App Store Connect API issuer UUID (or legacy APPLE_NOTARY_ISSUER_ID)
  APP_STORE_CONNECT_API_PRIVATE_KEY App Store Connect API .p8 PEM private key (or legacy APPLE_NOTARY_PRIVATE_KEY / APPLE_NOTARY_KEY_BASE64)
  APPLE_ID                          Apple ID (alternative to API key notarization)
  APPLE_TEAM_ID                     Apple Team ID (for Apple ID notarization)
  APPLE_APP_SPECIFIC_PASSWORD       App-specific password (for Apple ID notarization)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --runtime) RUNTIME_DIR="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --icon) ICON_PNG="$2"; shift 2 ;;
    --phase) PHASE="$2"; shift 2 ;;
    --work-dir) CUSTOM_WORK_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

case "$PHASE" in
  all|sign-app|notarize-app|package-dmg|notarize-dmg|finish-dmg) ;;
  *) echo "Error: unsupported --phase '$PHASE'." >&2; usage >&2; exit 1 ;;
esac

if [[ "$PHASE" != "all" && -z "$CUSTOM_WORK_DIR" ]]; then
  echo "Error: --work-dir is required when --phase is not 'all'." >&2
  usage >&2
  exit 1
fi

if [[ -z "$BINARY" || -z "$RUNTIME_DIR" || -z "$OUT_DIR" ]]; then
  echo "Error: --binary, --runtime, and --out are required." >&2
  usage >&2
  exit 1
fi

if [[ ! -f "$BINARY" ]]; then
  echo "Error: binary not found: $BINARY" >&2
  exit 1
fi

if [[ ! -d "$RUNTIME_DIR" ]]; then
  echo "Error: runtime directory not found: $RUNTIME_DIR" >&2
  exit 1
fi

case "$ARCH" in
  arm64|aarch64) ARCH="arm64" ;;
  x64|x86_64|amd64) ARCH="x64" ;;
  *) echo "Error: unsupported macOS arch '$ARCH' (expected arm64 or x64)." >&2; exit 1 ;;
esac

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

OWN_WORK_DIR=0
if [[ -n "$CUSTOM_WORK_DIR" ]]; then
  mkdir -p "$CUSTOM_WORK_DIR"
  WORK_DIR="$(cd "$CUSTOM_WORK_DIR" && pwd)"
else
  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/squirmy-macos-pkg.XXXXXX")"
  OWN_WORK_DIR=1
fi
TEMP_NOTARY_KEY_FILE=""
cleanup() {
  if [[ -n "$TEMP_NOTARY_KEY_FILE" && -f "$TEMP_NOTARY_KEY_FILE" ]]; then
    rm -f "$TEMP_NOTARY_KEY_FILE"
  fi
  if [[ "$OWN_WORK_DIR" == "1" ]]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

APP_NAME="Squirmy Server"
APP_BUNDLE="${WORK_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
CLEAN_VERSION="${VERSION#v}"
BUILD_VERSION="${SQUIRMY_BUILD_VERSION:-${CLEAN_VERSION}}"
APP_NOTARY_ZIP="${WORK_DIR}/Squirmy-Server-notarize.zip"
DMG_NAME="Squirmy-Server-${CLEAN_VERSION}-darwin-${ARCH}.dmg"
DMG_PATH="${OUT_DIR}/${DMG_NAME}"
DMG_STAGE="${WORK_DIR}/dmg-stage"

assemble_app() {
  rm -rf "$APP_BUNDLE"
  mkdir -p "$MACOS_DIR" "$RESOURCES_DIR"

  echo "Assembling ${APP_NAME}.app (v${VERSION}, darwin-${ARCH})..."
  cp "$BINARY" "${MACOS_DIR}/squirmy-tray"
  chmod 755 "${MACOS_DIR}/squirmy-tray"

  # Preserve symlinks inside the runtime (e.g. Postgres shared libraries and workspace links).
  cp -R "$RUNTIME_DIR" "${RESOURCES_DIR}/runtime"

  # Render Info.plist from template.
  sed \
    -e "s|__VERSION__|${CLEAN_VERSION}|g" \
    -e "s|__BUILD_VERSION__|${BUILD_VERSION}|g" \
    "${SCRIPT_DIR}/Info.plist.template" > "${CONTENTS_DIR}/Info.plist"

  # Generate Squirmy.icns from icon-512.png using macOS sips + iconutil.
  if [[ -f "$ICON_PNG" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    ICONSET_DIR="${WORK_DIR}/Squirmy.iconset"
    rm -rf "$ICONSET_DIR"
    mkdir -p "$ICONSET_DIR"
    sips -z 16 16     "$ICON_PNG" --out "${ICONSET_DIR}/icon_16x16.png" >/dev/null
    sips -z 32 32     "$ICON_PNG" --out "${ICONSET_DIR}/icon_16x16@2x.png" >/dev/null
    sips -z 32 32     "$ICON_PNG" --out "${ICONSET_DIR}/icon_32x32.png" >/dev/null
    sips -z 64 64     "$ICON_PNG" --out "${ICONSET_DIR}/icon_32x32@2x.png" >/dev/null
    sips -z 128 128   "$ICON_PNG" --out "${ICONSET_DIR}/icon_128x128.png" >/dev/null
    sips -z 256 256   "$ICON_PNG" --out "${ICONSET_DIR}/icon_128x128@2x.png" >/dev/null
    sips -z 256 256   "$ICON_PNG" --out "${ICONSET_DIR}/icon_256x256.png" >/dev/null
    sips -z 512 512   "$ICON_PNG" --out "${ICONSET_DIR}/icon_256x256@2x.png" >/dev/null
    sips -z 512 512   "$ICON_PNG" --out "${ICONSET_DIR}/icon_512x512.png" >/dev/null
    cp "$ICON_PNG"    "${ICONSET_DIR}/icon_512x512@2x.png"
    iconutil -c icns "$ICONSET_DIR" -o "${RESOURCES_DIR}/Squirmy.icns"
  else
    echo "Skipping .icns generation (icon source or macOS iconutil not available)."
  fi
}

ENTITLEMENTS="${SCRIPT_DIR}/entitlements.plist"
SIGN_IDENTITY="${APPLE_DEVELOPER_ID_APP:-}"
SIGN_IDENTITY_LABEL="${SIGN_IDENTITY}"

if [[ "${SQUIRMY_SIGN_MACOS:-}" == "0" ]]; then
  SIGN_IDENTITY=""
  SIGN_IDENTITY_LABEL=""
elif [[ -z "$SIGN_IDENTITY" ]] && command -v security >/dev/null 2>&1; then
  keychain_args=()
  if [[ -n "${SIGNING_KEYCHAIN:-}" ]]; then
    keychain_args=("$SIGNING_KEYCHAIN")
  fi
  detected_line="$(security find-identity -v -p codesigning "${keychain_args[@]}" 2>/dev/null | grep 'Developer ID Application:' | head -n 1 || true)"
  if [[ -n "$detected_line" ]]; then
    detected_hash="$(printf '%s\n' "$detected_line" | awk '{print $2}')"
    detected_name="$(printf '%s\n' "$detected_line" | sed -n 's/.*"\(.*\)".*/\1/p')"
    if [[ "$detected_hash" =~ ^[0-9A-Fa-f]{40}$ ]]; then
      SIGN_IDENTITY="$detected_hash"
      SIGN_IDENTITY_LABEL="${detected_name:-$detected_hash}"
    elif [[ -n "$detected_name" ]]; then
      SIGN_IDENTITY="$detected_name"
      SIGN_IDENTITY_LABEL="$detected_name"
    fi
  fi
fi

if [[ "${SQUIRMY_SIGN_MACOS:-}" == "1" && -z "$SIGN_IDENTITY" ]]; then
  echo "Error: SQUIRMY_SIGN_MACOS=1 is set, but no Developer ID Application signing identity was found." >&2
  exit 1
fi

NOTARY_KEY_ID="${APP_STORE_CONNECT_API_KEY_ID:-${APPLE_NOTARY_KEY_ID:-}}"
NOTARY_ISSUER_ID="${APP_STORE_CONNECT_API_ISSUER_ID:-${APPLE_NOTARY_ISSUER_ID:-}}"
NOTARY_KEY_PATH=""
NOTARY_MODE=""

if [[ -n "$NOTARY_KEY_ID" && -n "$NOTARY_ISSUER_ID" ]]; then
  if [[ -n "${APPLE_API_KEY_PATH:-}" ]]; then
    if [[ ! -f "$APPLE_API_KEY_PATH" ]]; then
      echo "Error: APPLE_API_KEY_PATH does not exist: $APPLE_API_KEY_PATH" >&2
      exit 1
    fi
    NOTARY_KEY_PATH="$APPLE_API_KEY_PATH"
    NOTARY_MODE="api-key"
  elif [[ -n "${APP_STORE_CONNECT_API_PRIVATE_KEY:-}" ]]; then
    TEMP_NOTARY_KEY_FILE="${WORK_DIR}/AuthKey_${NOTARY_KEY_ID}.p8"
    printf '%s' "$APP_STORE_CONNECT_API_PRIVATE_KEY" > "$TEMP_NOTARY_KEY_FILE"
    chmod 600 "$TEMP_NOTARY_KEY_FILE"
    NOTARY_KEY_PATH="$TEMP_NOTARY_KEY_FILE"
    NOTARY_MODE="api-key"
  elif [[ -n "${APPLE_NOTARY_KEY_BASE64:-}" ]]; then
    TEMP_NOTARY_KEY_FILE="${WORK_DIR}/AuthKey_${NOTARY_KEY_ID}.p8"
    printf '%s' "$APPLE_NOTARY_KEY_BASE64" | base64 --decode > "$TEMP_NOTARY_KEY_FILE"
    chmod 600 "$TEMP_NOTARY_KEY_FILE"
    NOTARY_KEY_PATH="$TEMP_NOTARY_KEY_FILE"
    NOTARY_MODE="api-key"
  elif [[ -n "${APPLE_NOTARY_PRIVATE_KEY:-}" ]]; then
    TEMP_NOTARY_KEY_FILE="${WORK_DIR}/AuthKey_${NOTARY_KEY_ID}.p8"
    printf '%s\n' "$APPLE_NOTARY_PRIVATE_KEY" > "$TEMP_NOTARY_KEY_FILE"
    chmod 600 "$TEMP_NOTARY_KEY_FILE"
    NOTARY_KEY_PATH="$TEMP_NOTARY_KEY_FILE"
    NOTARY_MODE="api-key"
  fi
elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
  NOTARY_MODE="apple-id"
fi

if [[ "${SQUIRMY_NOTARIZE_MACOS:-}" == "1" ]]; then
  if [[ -z "$SIGN_IDENTITY" ]]; then
    echo "Error: SQUIRMY_NOTARIZE_MACOS=1 requires a Developer ID Application signing identity." >&2
    exit 1
  fi
  if [[ -z "$NOTARY_MODE" ]]; then
    echo "Error: SQUIRMY_NOTARIZE_MACOS=1 is set, but Apple notarization credentials are missing." >&2
    exit 1
  fi
fi

codesign_with_keychain() {
  local extra_args=()
  if [[ -n "${SIGNING_KEYCHAIN:-}" ]]; then
    extra_args=(--keychain "$SIGNING_KEYCHAIN")
  fi
  codesign "${extra_args[@]}" "$@"
}

sign_macho_file() {
  local target="$1"
  codesign_with_keychain \
    --force \
    --timestamp \
    --options runtime \
    --entitlements "$ENTITLEMENTS" \
    --sign "$SIGN_IDENTITY" \
    "$target"
}

submit_for_notarization() {
  local artifact="$1"
  if [[ "$NOTARY_MODE" == "api-key" ]]; then
    xcrun notarytool submit "$artifact" \
      --key "$NOTARY_KEY_PATH" \
      --key-id "$NOTARY_KEY_ID" \
      --issuer "$NOTARY_ISSUER_ID" \
      --wait
  else
    xcrun notarytool submit "$artifact" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_SPECIFIC_PASSWORD" \
      --wait
  fi
}

phase_sign_app() {
  assemble_app
  if [[ -n "$SIGN_IDENTITY" ]]; then
    echo "Signing nested runtime binaries with identity: ${SIGN_IDENTITY_LABEL}"
    # Sign all nested shared libraries, Node native addons, and Mach-O executables inside-out.
    while IFS= read -r -d '' file; do
      if file -b "$file" | grep -q "Mach-O"; then
        sign_macho_file "$file"
      fi
    done < <(find "${RESOURCES_DIR}/runtime" -type f \( -name "*.dylib" -o -name "*.so" -o -name "*.node" -o -perm -111 \) -print0)

    echo "Signing ${APP_NAME}.app..."
    sign_macho_file "${MACOS_DIR}/squirmy-tray"
    codesign_with_keychain \
      --force \
      --timestamp \
      --options runtime \
      --entitlements "$ENTITLEMENTS" \
      --sign "$SIGN_IDENTITY" \
      "$APP_BUNDLE"

    echo "Verifying app bundle signature..."
    codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

    if [[ -n "$NOTARY_MODE" ]]; then
      rm -f "$APP_NOTARY_ZIP"
      ditto -c -k --keepParent "$APP_BUNDLE" "$APP_NOTARY_ZIP"
    fi
  else
    echo "No Developer ID Application signing identity available; producing an unsigned macOS app and DMG."
  fi
}

phase_notarize_app() {
  if [[ -n "$SIGN_IDENTITY" && -n "$NOTARY_MODE" ]]; then
    echo "Submitting ${APP_NAME}.app (darwin-${ARCH}) for Apple notarization (${NOTARY_MODE})..."
    submit_for_notarization "$APP_NOTARY_ZIP"
    rm -f "$APP_NOTARY_ZIP"
  fi
}

phase_package_dmg() {
  if [[ -n "$SIGN_IDENTITY" && -n "$NOTARY_MODE" ]]; then
    echo "Stapling and verifying notarization ticket on ${APP_NAME}.app (darwin-${ARCH})..."
    xcrun stapler staple "$APP_BUNDLE"
    xcrun stapler validate "$APP_BUNDLE"
    spctl --assess --type execute --verbose=4 "$APP_BUNDLE"
  fi

  rm -rf "$DMG_STAGE"
  mkdir -p "$DMG_STAGE"
  if command -v ditto >/dev/null 2>&1; then
    ditto "$APP_BUNDLE" "${DMG_STAGE}/${APP_NAME}.app"
  else
    cp -R "$APP_BUNDLE" "${DMG_STAGE}/${APP_NAME}.app"
  fi
  ln -s /Applications "${DMG_STAGE}/Applications"

  echo "Creating DMG: ${DMG_PATH}"
  rm -f "$DMG_PATH"
  hdiutil create \
    -volname "${APP_NAME} ${CLEAN_VERSION}" \
    -srcfolder "$DMG_STAGE" \
    -ov \
    -format UDZO \
    -imagekey zlib-level=9 \
    "$DMG_PATH"

  if [[ -n "$SIGN_IDENTITY" ]]; then
    echo "Signing DMG (${DMG_NAME})..."
    codesign_with_keychain --force --timestamp --sign "$SIGN_IDENTITY" "$DMG_PATH"
    codesign --verify --verbose=2 "$DMG_PATH"
  fi
}

phase_notarize_dmg() {
  if [[ -n "$SIGN_IDENTITY" ]]; then
    if [[ -n "$NOTARY_MODE" ]]; then
      echo "Submitting DMG (darwin-${ARCH}) for Apple notarization (${NOTARY_MODE})..."
      submit_for_notarization "$DMG_PATH"
    else
      echo "Apple notarization credentials are not set; skipping notarization."
    fi
  fi
}

phase_finish_dmg() {
  if [[ -n "$SIGN_IDENTITY" && -n "$NOTARY_MODE" ]]; then
    echo "Stapling and verifying notarization ticket on DMG (darwin-${ARCH})..."
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
    spctl --assess --type open --context context:primary-signature --verbose=4 "$DMG_PATH"
  fi
  echo "macOS DMG ready: ${DMG_PATH}"
}

case "$PHASE" in
  all)
    phase_sign_app
    phase_notarize_app
    phase_package_dmg
    phase_notarize_dmg
    phase_finish_dmg
    ;;
  sign-app) phase_sign_app ;;
  notarize-app) phase_notarize_app ;;
  package-dmg) phase_package_dmg ;;
  notarize-dmg) phase_notarize_dmg ;;
  finish-dmg) phase_finish_dmg ;;
esac
