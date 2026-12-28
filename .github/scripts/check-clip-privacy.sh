#!/usr/bin/env bash
# Verifies an App Clip bundle's PrivacyInfo.xcprivacy manifest and Required Reason API usage.
#
#   check-clip-privacy.sh <path/to/SquirmyClip.app>
#
# Confirms PrivacyInfo.xcprivacy is embedded in the bundle and valid, then inspects the Mach-O
# binary's undefined symbols (`nm -u`) and Objective-C selectors (`__TEXT,__objc_methname`) for
# Apple's Required Reason APIs (ITMS-91053). Any referenced category missing from
# PrivacyInfo.xcprivacy fails the check.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <path/to/SquirmyClip.app>" >&2
  exit 2
fi

clip_app=$1
info_plist="$clip_app/Info.plist"
privacy="$clip_app/PrivacyInfo.xcprivacy"

fail() {
  echo "::error title=App Clip PrivacyInfo::$1" >&2
  exit 1
}

[ -f "$info_plist" ] || fail "Missing Info.plist in $clip_app."
[ -f "$privacy" ] || fail "Missing embedded PrivacyInfo.xcprivacy in $clip_app."

if ! lint_output=$(plutil -lint "$privacy" 2>&1); then
  echo "$lint_output" >&2
  fail "Invalid PrivacyInfo.xcprivacy in $clip_app."
fi

executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info_plist")
binary="$clip_app/$executable"
[ -x "$binary" ] || fail "Missing executable $binary."

privacy_json=$(plutil -convert json -o - "$privacy")
jq -e '.NSPrivacyTracking == false' >/dev/null <<< "$privacy_json" \
  || fail "NSPrivacyTracking must be false in $privacy."
jq -e '
  (.NSPrivacyAccessedAPITypes | type == "array") and
  all(.NSPrivacyAccessedAPITypes[];
    (type == "object") and
    (.NSPrivacyAccessedAPIType | type == "string" and length > 0) and
    (.NSPrivacyAccessedAPITypeReasons | type == "array" and length > 0 and all(.[]; type == "string" and length > 0))
  )
' >/dev/null <<< "$privacy_json" \
  || fail "NSPrivacyAccessedAPITypes in $privacy must list non-empty category names and reason codes."

declared_categories=$(jq -r '.NSPrivacyAccessedAPITypes[].NSPrivacyAccessedAPIType' <<< "$privacy_json")
symbols=$(nm -u "$binary" | awk 'NF > 0 && !/:$/ { print $NF }' | sort -u)
selectors=$(otool -v -s __TEXT __objc_methname "$binary" | awk '$1 ~ /^[0-9a-fA-F]+$/ && NF >= 2 { print $2 }' | sort -u)

failed=0
check_category() {
  local category=$1 sym_pattern=$2 sel_pattern=$3
  local found=() match

  if [ -n "$sym_pattern" ]; then
    while IFS= read -r match; do
      [ -n "$match" ] && found+=("symbol:$match")
    done < <(grep -Ex "$sym_pattern" <<< "$symbols" || true)
  fi

  if [ -n "$sel_pattern" ]; then
    while IFS= read -r match; do
      [ -n "$match" ] && found+=("selector:$match")
    done < <(grep -Ex "$sel_pattern" <<< "$selectors" || true)
  fi

  if [ "${#found[@]}" -eq 0 ]; then
    return 0
  fi

  if grep -Fxq "$category" <<< "$declared_categories"; then
    echo "OK: $category is declared (${found[*]})."
    return 0
  fi

  echo "::error title=App Clip PrivacyInfo::$executable references $category (${found[*]}) without declaring it in PrivacyInfo.xcprivacy. Remove the API call under #if SQUIRMY_GUEST_UI or declare $category and its reason in apps/clip/PrivacyInfo.xcprivacy." >&2
  failed=1
}

check_category \
  NSPrivacyAccessedAPICategorySystemBootTime \
  '_?mach_absolute_time|_objc_msgSend[$]systemUptime' \
  'systemUptime'

check_category \
  NSPrivacyAccessedAPICategoryFileTimestamp \
  '_NSURL(CreationDate|ContentModificationDate|ContentAccessDate)Key|_NSFile(Creation|Modification)Date|_(getattrlist|getattrlistbulk|fgetattrlist|getattrlistat)|_(stat|fstat|fstatat|lstat)([$]INODE64)?|_objc_msgSend[$](fileCreationDate|fileModificationDate)' \
  'fileCreationDate|fileModificationDate'

check_category \
  NSPrivacyAccessedAPICategoryDiskSpace \
  '_NSURLVolume(AvailableCapacity|AvailableCapacityForImportantUsage|AvailableCapacityForOpportunisticUsage|TotalCapacity)Key|_NSFileSystem(Free)?Size|_(statfs|fstatfs)([$]INODE64)?|_(statvfs|fstatvfs)' \
  ''

check_category \
  NSPrivacyAccessedAPICategoryActiveKeyboards \
  '_objc_msgSend[$]activeInputModes' \
  'activeInputModes'

check_category \
  NSPrivacyAccessedAPICategoryUserDefaults \
  '_OBJC_CLASS_[$]_NSUserDefaults|_objc_msgSend[$]standardUserDefaults' \
  'standardUserDefaults'

if [ "$failed" -ne 0 ]; then
  exit 1
fi

echo "PrivacyInfo.xcprivacy verified for $clip_app."
