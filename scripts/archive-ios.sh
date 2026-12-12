#!/usr/bin/env bash
# Local export only. Run on the signing Mac with Xcode, XcodeGen, Ruby and gh.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

fail() { echo "$1" >&2; exit 1; }
[[ $# == 0 && -z ${XCODE_XCCONFIG_FILE+x} ]] || fail "Archive does not accept overrides."
unset TAVA_DB_URL
sha=$(git rev-parse HEAD)
python3 scripts/preflight.py main
python3 scripts/preflight.py mobile
python3 scripts/check-xcodegen.py
[[ $(git rev-parse HEAD) == "$sha" ]] || fail "HEAD changed during preflight."
versions=$(python3 - "$sha" <<'PY'
import sys
from scripts.preflight import mobile_versions
version, _, build = mobile_versions(sys.argv[1])
print(version, build)
PY
)
read -r version build <<<"$versions"

# Regenerate in isolation. Ignored sources and existing DerivedData must not enter the build.
out=$(mktemp -d "$HOME/TAVA-iOS.XXXXXXXX")
trap 'rm -rf -- "$out"' EXIT
work="$out/work"
ios="$work/iOS"
mkdir "$work"
git archive "$sha" iOS | tar -xf - -C "$work"
cp iOS/Config.xcconfig "$ios/"
python3 scripts/check-client-config.py --ios "$ios/Config.xcconfig"
cp -R "$ios" "$work/before"
(cd "$ios" && xcodegen generate) >/dev/null 2>&1 || fail "XcodeGen failed."
diff -qr "$work/before" "$ios" >/dev/null || fail "Commit regenerated iOS inputs before archiving."

# Config.xcconfig supplies client settings only. Re-serialize the validated export
# options so Xcode sees exactly the parsed values.
python3 - "$ios" "$work/export.plist" 2>/dev/null <<'PY' || fail "Unexpected signing, export or build overrides."
from pathlib import Path
import plistlib
import sys
ios = Path(sys.argv[1])
for line in (ios / "Config.xcconfig").read_text(encoding="utf-8-sig").splitlines():
    setting = line.partition("//")[0].strip()
    if setting and setting.partition("=")[0].strip() not in {"SUPABASE_PROJECT_URL", "SUPABASE_ANON_KEY"}:
        sys.exit(1)
options = plistlib.loads((ios / "ExportOptionsTestFlight.plist").read_bytes())
profile = options["provisioningProfiles"]["com.tava.TAVAttendance"]
if not isinstance(profile, str) or not profile.strip() or options != {
    "destination": "export", "method": "app-store-connect", "signingStyle": "manual",
    "signingCertificate": "iPhone Distribution", "teamID": "DUU8J39BA7",
    "provisioningProfiles": {"com.tava.TAVAttendance": profile}, "stripSwiftSymbols": True,
}:
    sys.exit(1)
Path(sys.argv[2]).write_bytes(plistlib.dumps(options))
PY

verify_app() {
  local app=$1
  codesign --verify --deep --strict -R='anchor apple generic and identifier "com.tava.TAVAttendance" and certificate leaf[subject.OU] = "DUU8J39BA7"' \
    "$app" >/dev/null 2>&1 || fail "App signature verification failed."
  python3 scripts/check-client-config.py --plist "$app/Info.plist"
  python3 - "$app/Info.plist" "$version" "$build" 2>/dev/null <<'PY' || fail "Unexpected app identity or version."
from pathlib import Path
import plistlib
import sys
info = plistlib.loads(Path(sys.argv[1]).read_bytes())
if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"], info["CFBundleVersion"]) != (
    "com.tava.TAVAttendance", sys.argv[2], sys.argv[3]
):
    sys.exit(1)
PY
}

archive="$out/TAVAttendance.xcarchive"
echo "Archiving TAVAttendance $version ($build) at $sha."
(cd "$ios" && xcodebuild archive -project TAVAttendance.xcodeproj -scheme TAVAttendance \
  -configuration Release -destination 'generic/platform=iOS' -onlyUsePackageVersionsFromResolvedFile \
  -derivedDataPath "$work/DerivedData" -archivePath "$archive") >/dev/null 2>&1 || fail "Release archive failed."
verify_app "$archive/Products/Applications/TAVAttendance.app"
xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$work/export.plist" \
  -exportPath "$out/export" >/dev/null 2>&1 || fail "Local export failed."
ipa="$out/export/TAVAttendance.ipa"
unzip -q "$ipa" -d "$work/unpacked" >/dev/null 2>&1 || fail "Cannot inspect exported IPA."
verify_app "$work/unpacked/Payload/TAVAttendance.app"
python3 scripts/preflight.py main
[[ $(git rev-parse HEAD) == "$sha" ]] || fail "HEAD changed during the build."
(
  cd "$out"
  printf 'commit %s\nversion %s\nbuild %s\n' "$sha" "$version" "$build"
  shasum -a 256 export/TAVAttendance.ipa
) >"$out/manifest.txt"
rm -rf -- "$work"
trap - EXIT
echo "Verified local archive, IPA and manifest in $out"
