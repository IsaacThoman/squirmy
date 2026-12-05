#!/usr/bin/env bash
# Writes SquirmyWatch.xcodeproj from project.json, for building and testing the watch app alone.
# The iPhone app embeds the same sources through apps/mobile/modules/watch.
set -euo pipefail
cd "$(dirname "$0")/.."
cp ../mobile/assets/icon.png App/Assets.xcassets/AppIcon.appiconset/AppIcon.png
xcodegen generate --spec project.json --quiet
