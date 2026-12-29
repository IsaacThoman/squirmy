#!/usr/bin/env bash
# Installs ffmpeg and fpcalc on a GitHub runner.
#
# When AUDIO_TOOLS_CACHE_DIR contains cached .deb archives for the current runner image,
# installs them offline with dpkg so shards do not repeatedly hit Ubuntu apt mirrors.
# On a cache miss, fetches from the Ubuntu archive with bounded download times and
# mirror fallbacks, leaving the downloaded .deb files in AUDIO_TOOLS_CACHE_DIR for
# the workflow to cache.
set -euo pipefail

packages=(ffmpeg libchromaprint-tools)
runner_apt_options=(
  -o APT::Update::Error-Mode=any
  -o Acquire::Languages=none
  -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false
  -o Acquire::IndexTargets::deb::CNF::DefaultEnabled=false
)

verify_tools() {
  # Avoid `ffmpeg -version | head -1` under pipefail: head closes the pipe early and
  # causes ffmpeg to exit 141 (SIGPIPE). Propagate every failure explicitly because
  # bash disables `set -e` when functions run inside an `if` condition.
  local ffmpeg_ver
  ffmpeg_ver=$(ffmpeg -version) || return $?
  printf '%s\n' "${ffmpeg_ver%%$'\n'*}" || return $?
  fpcalc -version || return $?
}

reset_cache_dir() {
  # Propagate failures explicitly because `download` runs inside `if` conditions
  # where bash disables `set -e`.
  if [[ -n "$cache_dir" ]]; then
    sudo rm -f "$cache_dir"/*.deb "$cache_dir"/partial/* || return $?
    mkdir -p "$cache_dir/partial" || return $?
  fi
}

cache_dir=${AUDIO_TOOLS_CACHE_DIR:-}
fix_broken=()
if [[ -n "$cache_dir" ]]; then
  mkdir -p "$cache_dir"
  shopt -s nullglob
  cached_debs=("$cache_dir"/*.deb)
  shopt -u nullglob
  if (( ${#cached_debs[@]} > 0 )); then
    echo "Installing ${#cached_debs[@]} cached audio-tool packages from ${cache_dir}."
    if sudo DEBIAN_FRONTEND=noninteractive dpkg -i "${cached_debs[@]}" && verify_tools; then
      exit 0
    fi
    echo '::warning::Cached audio-tool packages failed to install; clearing cache and falling back to apt mirrors.'
    reset_cache_dir
    fix_broken=(--fix-broken)
  fi
  mkdir -p "$cache_dir/partial"
  runner_apt_options+=(-o "Dir::Cache::Archives=$cache_dir")
fi

download() {
  # Clear any partial or older-mirror .deb archives before each mirror attempt so a
  # failover cannot leave mixed package versions in AUDIO_TOOLS_CACHE_DIR.
  reset_cache_dir || return $?
  # Bound the total fetch time even if the mirror keeps transferring slowly.
  # Finish downloading before letting apt start dpkg.
  sudo timeout --kill-after=5s 45s apt-get "${apt_options[@]}" update &&
    sudo timeout --kill-after=5s 90s apt-get "${apt_options[@]}" \
      --yes --no-install-recommends --download-only ${fix_broken[@]+"${fix_broken[@]}"} install "${packages[@]}"
}

write_sources() {
  local mirror=$1
  local security_mirror=${2:-$1}
  cat > "$archive_sources" <<SOURCES
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${mirror} noble main restricted universe multiverse
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${mirror} noble-updates main restricted universe multiverse
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${security_mirror} noble-security main restricted universe multiverse
SOURCES
}

archive_sources=$(mktemp)
trap 'rm -f "$archive_sources"' EXIT
write_sources https://archive.ubuntu.com/ubuntu/ https://security.ubuntu.com/ubuntu/
apt_options=("${runner_apt_options[@]}" -o "Dir::Etc::sourcelist=$archive_sources" -o Dir::Etc::sourceparts=-)

if download; then
  echo 'Downloaded the audio tools from the Ubuntu archive.'
else
  echo '::warning::Downloads from the Ubuntu archive failed or timed out. Retrying with the runner apt sources.'
  apt_options=("${runner_apt_options[@]}")
  if download; then
    echo 'Downloaded the audio tools from the runner apt sources.'
  else
    echo '::warning::Downloads from the runner apt sources failed or timed out. Retrying with the Azure Ubuntu mirror.'
    write_sources http://azure.archive.ubuntu.com/ubuntu/
    apt_options=("${runner_apt_options[@]}" -o "Dir::Etc::sourcelist=$archive_sources" -o Dir::Etc::sourceparts=-)
    download
    echo 'Downloaded the audio tools from the Azure Ubuntu mirror.'
  fi
fi

sudo DEBIAN_FRONTEND=noninteractive apt-get "${apt_options[@]}" \
  --yes --no-install-recommends --no-download ${fix_broken[@]+"${fix_broken[@]}"} install "${packages[@]}"
if [[ -n "$cache_dir" ]]; then
  sudo rm -rf "$cache_dir/lock" "$cache_dir/partial"
  sudo chown -R "$(id -u):$(id -g)" "$cache_dir"
fi
verify_tools
