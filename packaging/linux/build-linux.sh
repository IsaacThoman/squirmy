#!/usr/bin/env bash
# Builds Linux packages for Squirmy Server: .tar.gz, .deb, .rpm (via nfpm), and .AppImage (when appimagetool is available).
#
# Usage:
#   bash packaging/linux/build-linux.sh \
#     --binary <path/to/squirmy-tray> \
#     --runtime <path/to/runtime-dir> \
#     --version <semver> \
#     --arch <x64|arm64> \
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
  $(basename "$0") --binary <squirmy-tray> --runtime <runtime-dir> --version <ver> --arch <x64|arm64> --out <dir> [--icon <png>]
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
  x64|x86_64|amd64)
    ARCH="x64"
    NFPM_ARCH="amd64"
    APPIMAGE_ARCH="x86_64"
    ;;
  arm64|aarch64)
    ARCH="arm64"
    NFPM_ARCH="arm64"
    APPIMAGE_ARCH="aarch64"
    ;;
  *)
    echo "Error: unsupported Linux arch '$ARCH' (expected x64 or arm64)." >&2
    exit 1
    ;;
esac

BINARY="$(cd "$(dirname "$BINARY")" && pwd)/$(basename "$BINARY")"
RUNTIME_DIR="$(cd "$RUNTIME_DIR" && pwd)"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
CLEAN_VERSION="${VERSION#v}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/squirmy-linux-pkg.XXXXXX")"
PIDS=()
NAMES=()

cleanup() {
  local pid
  if (( ${#PIDS[@]} > 0 )); then
    for pid in "${PIDS[@]}"; do
      wait "$pid" 2>/dev/null || true
    done
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# Prepare all immutable staging inputs synchronously before launching workers
# so a setup failure under `set -e` never triggers cleanup while a worker runs.
TAR_STAGE="${WORK_DIR}/squirmy-server-${CLEAN_VERSION}-linux-${ARCH}"
mkdir -p "$TAR_STAGE"
cp "$BINARY" "${TAR_STAGE}/squirmy-tray"
chmod 755 "${TAR_STAGE}/squirmy-tray"
cp -a "$RUNTIME_DIR" "${TAR_STAGE}/runtime"
cp "${SCRIPT_DIR}/squirmy.desktop" "${TAR_STAGE}/squirmy.desktop"
cp "${SCRIPT_DIR}/squirmy.service" "${TAR_STAGE}/squirmy.service"

HAS_NFPM=0
NFPM_CFG="${WORK_DIR}/nfpm.yaml"
if command -v nfpm >/dev/null 2>&1; then
  HAS_NFPM=1
  sed \
    -e "s|__ARCH__|${NFPM_ARCH}|g" \
    -e "s|__VERSION__|${CLEAN_VERSION}|g" \
    -e "s|__BINARY__|${BINARY}|g" \
    -e "s|__RUNTIME_DIR__|${RUNTIME_DIR}|g" \
    -e "s|__DESKTOP_FILE__|${SCRIPT_DIR}/squirmy.desktop|g" \
    -e "s|__ICON_FILE__|${ICON_PNG}|g" \
    -e "s|__SERVICE_FILE__|${SCRIPT_DIR}/squirmy.service|g" \
    "${SCRIPT_DIR}/nfpm.yaml.template" > "$NFPM_CFG"
fi

# Build .tar.gz, .deb, and .rpm concurrently from the prepared staging inputs.
TAR_PATH="${OUT_DIR}/Squirmy-Server-${CLEAN_VERSION}-linux-${ARCH}.tar.gz"
echo "Creating portable tarball: ${TAR_PATH}"
(
  if command -v pigz >/dev/null 2>&1; then
    tar --use-compress-program=pigz -cf "$TAR_PATH" -C "$WORK_DIR" "$(basename "$TAR_STAGE")"
  else
    tar -czf "$TAR_PATH" -C "$WORK_DIR" "$(basename "$TAR_STAGE")"
  fi
) &
PIDS+=($!)
NAMES+=("tar.gz")

if (( HAS_NFPM == 1 )); then
  DEB_PATH="${OUT_DIR}/squirmy-server-${CLEAN_VERSION}-linux-${ARCH}.deb"
  RPM_PATH="${OUT_DIR}/squirmy-server-${CLEAN_VERSION}-linux-${ARCH}.rpm"

  echo "Building Debian package: ${DEB_PATH}"
  nfpm package --config "$NFPM_CFG" --packager deb --target "$DEB_PATH" &
  PIDS+=($!)
  NAMES+=("deb")

  echo "Building RPM package: ${RPM_PATH}"
  nfpm package --config "$NFPM_CFG" --packager rpm --target "$RPM_PATH" &
  PIDS+=($!)
  NAMES+=("rpm")
else
  echo "nfpm not found on PATH; skipping .deb and .rpm generation."
fi

FAILED_STAGES=()
for i in "${!PIDS[@]}"; do
  if ! wait "${PIDS[$i]}"; then
    FAILED_STAGES+=("${NAMES[$i]}")
  fi
done
PIDS=()

if (( ${#FAILED_STAGES[@]} > 0 )); then
  echo "Error: Linux packaging failed for stage(s): ${FAILED_STAGES[*]}." >&2
  exit 1
fi

# 3. AppImage when appimagetool is available
if command -v appimagetool >/dev/null 2>&1; then
  APPDIR="${WORK_DIR}/Squirmy-Server.AppDir"
  mkdir -p "${APPDIR}/usr/bin" "${APPDIR}/usr/lib/squirmy" "${APPDIR}/usr/share/squirmy" \
           "${APPDIR}/usr/share/applications" "${APPDIR}/usr/share/icons/hicolor/512x512/apps"

  cp "$BINARY" "${APPDIR}/usr/bin/squirmy-tray"
  chmod 755 "${APPDIR}/usr/bin/squirmy-tray"
  cp -a "$RUNTIME_DIR" "${APPDIR}/usr/lib/squirmy/runtime"
  ln -s ../lib/squirmy/runtime "${APPDIR}/usr/share/squirmy/runtime"

  sed 's|Exec=/usr/bin/squirmy-tray|Exec=squirmy-tray|' "${SCRIPT_DIR}/squirmy.desktop" > "${APPDIR}/squirmy.desktop"
  cp "${APPDIR}/squirmy.desktop" "${APPDIR}/usr/share/applications/squirmy.desktop"

  if [[ -f "$ICON_PNG" ]]; then
    cp "$ICON_PNG" "${APPDIR}/squirmy.png"
    cp "$ICON_PNG" "${APPDIR}/.DirIcon"
    cp "$ICON_PNG" "${APPDIR}/usr/share/icons/hicolor/512x512/apps/squirmy.png"
  fi

  cat > "${APPDIR}/AppRun" <<'APPRUN'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "${0}")")"
exec "${HERE}/usr/bin/squirmy-tray" --runtime-dir "${HERE}/usr/lib/squirmy/runtime" "$@"
APPRUN
  chmod 755 "${APPDIR}/AppRun"

  APPIMAGE_PATH="${OUT_DIR}/Squirmy-Server-${CLEAN_VERSION}-linux-${ARCH}.AppImage"
  echo "Building AppImage: ${APPIMAGE_PATH}"
  ARCH="${APPIMAGE_ARCH}" appimagetool --no-appstream "$APPDIR" "$APPIMAGE_PATH"
else
  echo "appimagetool not found on PATH; skipping .AppImage generation."
fi

echo "Linux packaging complete in ${OUT_DIR}"
