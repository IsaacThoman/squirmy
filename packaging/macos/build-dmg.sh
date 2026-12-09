#!/usr/bin/env bash
# Builds Squirmy.app and packages it into a macOS .dmg installer.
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

usage() {
  cat <<EOF
Usage:
  $(basename "$0") --binary <squirmy-tray> --runtime <runtime-dir> --version <ver> --arch <arm64|x64> --out <dir> [--icon <png>]

Optional signing & notarization environment variables:
  APPLE_DEVELOPER_ID_APP     Developer ID Application signing identity
  APPLE_NOTARY_KEY_BASE64    Base64-encoded App Store Connect API .p8 key (or APPLE_NOTARY_PRIVATE_KEY)
  APPLE_NOTARY_KEY_ID        App Store Connect API key ID
  APPLE_NOTARY_ISSUER_ID     App Store Connect API issuer ID
  APPLE_ID                   Apple ID (alternative to API key notarization)
  APPLE_TEAM_ID              Apple Team ID (for Apple ID notarization)
  APPLE_APP_SPECIFIC_PASSWORD App-specific password (for Apple ID notarization)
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
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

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

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/squirmy-macos-pkg.XXXXXX")"
NOTARY_KEY_FILE=""
cleanup() {
  if [[ -n "$NOTARY_KEY_FILE" && -f "$NOTARY_KEY_FILE" ]]; then
    rm -f "$NOTARY_KEY_FILE"
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

APP_BUNDLE="${WORK_DIR}/Squirmy.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

mkdir -p "$MACOS_DIR" "$RESOURCES_DIR"

echo "Assembling Squirmy.app (v${VERSION}, darwin-${ARCH})..."
cp "$BINARY" "${MACOS_DIR}/squirmy-tray"
chmod 755 "${MACOS_DIR}/squirmy-tray"

# Preserve symlinks inside the runtime (e.g. Postgres shared libraries and workspace links).
cp -R "$RUNTIME_DIR" "${RESOURCES_DIR}/runtime"

# Render Info.plist from template.
CLEAN_VERSION="${VERSION#v}"
BUILD_VERSION="${SQUIRMY_BUILD_VERSION:-${CLEAN_VERSION}}"
sed \
  -e "s|__VERSION__|${CLEAN_VERSION}|g" \
  -e "s|__BUILD_VERSION__|${BUILD_VERSION}|g" \
  "${SCRIPT_DIR}/Info.plist.template" > "${CONTENTS_DIR}/Info.plist"

# Generate Squirmy.icns from icon-512.png using macOS sips + iconutil.
if [[ -f "$ICON_PNG" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET_DIR="${WORK_DIR}/Squirmy.iconset"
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

ENTITLEMENTS="${SCRIPT_DIR}/entitlements.plist"

sign_macho_file() {
  local target="$1"
  codesign \
    --force \
    --timestamp \
    --options runtime \
    --entitlements "$ENTITLEMENTS" \
    --sign "$APPLE_DEVELOPER_ID_APP" \
    "$target"
}

if [[ -n "${APPLE_DEVELOPER_ID_APP:-}" ]]; then
  echo "Signing nested runtime binaries with identity: ${APPLE_DEVELOPER_ID_APP}"
  # Sign all nested shared libraries, Node native addons, and Mach-O executables inside-out.
  while IFS= read -r -d '' file; do
    if file -b "$file" | grep -q "Mach-O"; then
      sign_macho_file "$file"
    fi
  done < <(find "${RESOURCES_DIR}/runtime" -type f \( -name "*.dylib" -o -name "*.so" -o -name "*.node" -o -perm -111 \) -print0)

  echo "Signing Squirmy.app..."
  sign_macho_file "${MACOS_DIR}/squirmy-tray"
  codesign \
    --force \
    --timestamp \
    --options runtime \
    --entitlements "$ENTITLEMENTS" \
    --sign "$APPLE_DEVELOPER_ID_APP" \
    "$APP_BUNDLE"

  echo "Verifying app bundle signature..."
  codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"
else
  echo "APPLE_DEVELOPER_ID_APP is not set; producing an unsigned macOS app and DMG."
fi

DMG_NAME="Squirmy-${CLEAN_VERSION}-darwin-${ARCH}.dmg"
DMG_PATH="${OUT_DIR}/${DMG_NAME}"
DMG_STAGE="${WORK_DIR}/dmg-stage"
mkdir -p "$DMG_STAGE"
cp -R "$APP_BUNDLE" "${DMG_STAGE}/Squirmy.app"
ln -s /Applications "${DMG_STAGE}/Applications"

echo "Creating DMG: ${DMG_PATH}"
rm -f "$DMG_PATH"
hdiutil create \
  -volname "Squirmy ${CLEAN_VERSION}" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$DMG_PATH"

if [[ -n "${APPLE_DEVELOPER_ID_APP:-}" ]]; then
  echo "Signing DMG..."
  codesign --force --timestamp --sign "$APPLE_DEVELOPER_ID_APP" "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"

  # Notarize using App Store Connect API key if configured, otherwise Apple ID credentials.
  if [[ -n "${APPLE_NOTARY_KEY_ID:-}" && -n "${APPLE_NOTARY_ISSUER_ID:-}" ]] && \
     [[ -n "${APPLE_NOTARY_KEY_BASE64:-}" || -n "${APPLE_NOTARY_PRIVATE_KEY:-}" ]]; then
    NOTARY_KEY_FILE="${WORK_DIR}/AuthKey_${APPLE_NOTARY_KEY_ID}.p8"
    if [[ -n "${APPLE_NOTARY_KEY_BASE64:-}" ]]; then
      printf '%s' "$APPLE_NOTARY_KEY_BASE64" | base64 --decode > "$NOTARY_KEY_FILE"
    else
      printf '%s\n' "$APPLE_NOTARY_PRIVATE_KEY" > "$NOTARY_KEY_FILE"
    fi
    chmod 600 "$NOTARY_KEY_FILE"

    echo "Submitting DMG for Apple notarization (API key)..."
    xcrun notarytool submit "$DMG_PATH" \
      --key "$NOTARY_KEY_FILE" \
      --key-id "$APPLE_NOTARY_KEY_ID" \
      --issuer "$APPLE_NOTARY_ISSUER_ID" \
      --wait

    echo "Stapling notarization ticket..."
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
  elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
    echo "Submitting DMG for Apple notarization (Apple ID)..."
    xcrun notarytool submit "$DMG_PATH" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_SPECIFIC_PASSWORD" \
      --wait

    echo "Stapling notarization ticket..."
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
  else
    echo "Apple notarization credentials are not set; skipping notarization."
  fi
fi

echo "macOS DMG ready: ${DMG_PATH}"
