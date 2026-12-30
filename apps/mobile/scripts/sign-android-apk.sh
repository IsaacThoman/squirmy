#!/usr/bin/env bash
# Replaces the signature on a release APK with the release key's, and checks the result.
#
#   sign-android-apk.sh <built.apk> <signed.apk>
#
# Gradle signs release builds with the public debug key from Expo's template. The release key is
# used only here, so npm, Expo prebuild and Gradle never see it.
#
# Needs ANDROID_HOME, SQUIRMY_ANDROID_VERSION, SQUIRMY_ANDROID_VERSION_CODE,
# ANDROID_SIGNING_KEYSTORE_BASE64 and ANDROID_SIGNING_KEYSTORE_PASSWORD.
set -euo pipefail

built=${1:?Usage: sign-android-apk.sh <built.apk> <signed.apk>}
signed=${2:?Usage: sign-android-apk.sh <built.apk> <signed.apk>}
package=com.isaacthoman.squirmy
alias=squirmy

for name in ANDROID_HOME SQUIRMY_ANDROID_VERSION SQUIRMY_ANDROID_VERSION_CODE \
  ANDROID_SIGNING_KEYSTORE_BASE64 ANDROID_SIGNING_KEYSTORE_PASSWORD; do
  if [ -z "${!name:-}" ]; then
    echo "$name is not set." >&2
    exit 1
  fi
done

# The newest stable build tools installed.
build_tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -name '[0-9]*' ! -name '*-*' | sort -V | tail -n 1)
if [ ! -x "$build_tools/apksigner" ] || [ ! -x "$build_tools/aapt2" ]; then
  echo "No Android build tools in $ANDROID_HOME." >&2
  exit 1
fi

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -f "$signed"

keystore=$work/release.p12
printf '%s' "$ANDROID_SIGNING_KEYSTORE_BASE64" | base64 --decode > "$keystore"
if ! keytool -exportcert -rfc -keystore "$keystore" -alias "$alias" \
  -storepass:env ANDROID_SIGNING_KEYSTORE_PASSWORD > "$work/release.pem" 2> /dev/null; then
  echo "Could not open the signing keystore. Check its password, and that its key is named \"$alias\"." >&2
  exit 1
fi
owner=$(keytool -printcert -file "$work/release.pem")
case "$owner" in
  *'CN=Android Debug'*)
    echo 'The signing keystore holds an Android debug key. Releases need their own key.' >&2
    exit 1
    ;;
esac
expected=$(sed -e '/^-----/d' "$work/release.pem" | tr -d '\r\n' | base64 --decode | openssl dgst -sha256 -r | cut -d ' ' -f 1)

"$build_tools/apksigner" sign \
  --ks "$keystore" --ks-type PKCS12 --ks-key-alias "$alias" \
  --ks-pass env:ANDROID_SIGNING_KEYSTORE_PASSWORD \
  --out "$work/signed.apk" "$built"

# Exactly one signer, and it is the release key.
"$build_tools/apksigner" verify --print-certs "$work/signed.apk" > "$work/certs"
actual=$(sed -n 's/.*certificate SHA-256 digest: //p' "$work/certs" | sort -u)
if [ "$actual" != "$expected" ]; then
  echo "The APK is not signed only by the release key." >&2
  exit 1
fi

badging=$("$build_tools/aapt2" dump badging "$work/signed.apk")
wanted="package: name='$package' versionCode='$SQUIRMY_ANDROID_VERSION_CODE' versionName='$SQUIRMY_ANDROID_VERSION'"
case "$badging" in
  "$wanted"*) ;;
  *)
    echo "Expected $wanted, but the APK says: ${badging%%$'\n'*}" >&2
    exit 1
    ;;
esac
case "$badging" in
  *application-debuggable*)
    echo 'The APK is a debuggable build.' >&2
    exit 1
    ;;
esac

mv "$work/signed.apk" "$signed"
chmod 644 "$signed"
echo "Signed $(basename "$signed"), version code $SQUIRMY_ANDROID_VERSION_CODE"
echo "Signing certificate SHA-256: $actual"
