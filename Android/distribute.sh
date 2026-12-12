#!/usr/bin/env bash
# Build + upload the release APK to Firebase App Distribution.
# Use JDK 17/21 (JAVA_HOME or PATH), Android SDK Build Tools, gh and Firebase CLI.
set -euo pipefail
cd "$(dirname "$0")"

APP_ID="${1:-${FIREBASE_APP_ID:-1:879371219921:android:dc7a8dbf4d8df141bf66f0}}"
fail() {
  echo "$1" >&2
  exit 1
}

sha=$(git rev-parse HEAD)
python3 ../scripts/preflight.py main
python3 ../scripts/preflight.py mobile
python3 ../scripts/check-client-config.py --android secrets.properties
versions=$(cd ../scripts && python3 -c 'from preflight import mobile_versions; print(*mobile_versions()[:2])')
read -r name code <<<"$versions"
[[ $(head -n 1 release-notes.txt) == *"v$name (build $code)" ]] ||
  fail "Release notes must identify the current Android version and build."

sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Android/Sdk"}}
[[ -d "$sdk" ]] || sdk="$HOME/Library/Android/sdk"
for tools in "$sdk"/build-tools/*; do
  if [[ -x "$tools/apksigner" && -x "$tools/aapt" ]]; then
    export PATH="$tools:$PATH"
  fi
done
command -v apksigner >/dev/null && command -v aapt >/dev/null ||
  fail "Install Android SDK Build Tools or set ANDROID_HOME."

# Gradle resolves the release keystore and alias. Keep the full report and build logs private.
expected=$(./gradlew :app:assembleRelease :app:signingReport --no-daemon --console=plain 2>&1 |
  awk '/^Variant:/ { release = ($2 == "release"); configured = 0 }
       /^Config:/ { configured = ($2 == "release") }
       release && configured && /^SHA-256:/ { gsub(/:/, "", $2); print tolower($2) }') ||
  fail "Release build or signing report failed."
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || fail "Missing or ambiguous release signing certificate."

# Verify and upload the same bytes even if another build starts during preflight.
work=$(mktemp -d)
apk="$work/app-release.apk"
trap 'rm -f -- "$apk"; rmdir -- "$work"' EXIT
cp app/build/outputs/apk/release/app-release.apk "$apk"
actual=$(apksigner verify --print-certs "$apk" 2>/dev/null |
  awk '/^Signer #[0-9]+ certificate SHA-256 digest:/ { print tolower($NF) }') ||
  fail "APK signature verification failed."
[[ "$actual" == "$expected" ]] || fail "APK signer does not match the release certificate."

package=$(aapt dump badging "$apk" 2>/dev/null | awk '/^package:/ { print }') || fail "Cannot inspect APK."
[[ "$package" == "package: name='com.example.tavattendance' versionCode='$code' versionName='$name'"* ]] ||
  fail "Unexpected APK package or version."

python3 ../scripts/preflight.py main
[[ $(git rev-parse HEAD) == "$sha" ]] || fail "HEAD changed during the release build."
firebase appdistribution:distribute "$apk" \
  --app "$APP_ID" \
  --release-notes-file release-notes.txt \
  --testers-file testers.txt >/dev/null 2>&1 ||
  fail "Could not confirm distribution. Check Firebase before retrying."
printf 'Firebase accepted Android %s build %s from %s.\n' "$name" "$code" "$sha"
