"""Build synthetic archives offline. No Xcode, signing assets or accounts required."""

import hashlib
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SHA = "a" * 40
PUBLIC = "sb_publishable_" + "private-marker" * 2
ANON = "SUPABASE_ANON_KEY"


class IOSArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        for path in ("scripts/archive-ios.sh", "scripts/check-client-config.py",
                     "station/tava_station/config.py", "iOS/ExportOptionsTestFlight.plist"):
            (root / path).parent.mkdir(exist_ok=True, parents=True)
            shutil.copy(ROOT / path, root / path)
        (root / "iOS/Config.xcconfig").write_text(
            f"// Test only\nSUPABASE_PROJECT_URL = https:/$()/test.invalid\n{ANON} = {PUBLIC}\n")
        (root / "scripts/check-xcodegen.py").write_text('import os, sys; sys.exit(os.environ["MODE"] == "spec")')
        (root / "scripts/preflight.py").write_text("""
import os, sys
from pathlib import Path
def mobile_versions(sha):
    assert sha == os.environ["SHA"]
    return "1.2.3", 8, 12
if __name__ == "__main__":
    check, = sys.argv[1:]
    if check == "main" and Path("built").exists():
        check = "recheck"
    with open("checks", "a") as log:
        print(check, file=log)
    sys.exit(check == os.environ["MODE"])
""")

        def stub(name, body, interpreter="/bin/bash -eu"):
            file = root / name
            file.write_text(f"#!{interpreter}\n{body}")
            file.chmod(0o700)

        stub("git", """
case "$*" in
  "rev-parse HEAD")
    if [[ $MODE == moved && -e built ]]; then echo changed; else echo "$SHA"; fi ;;
  "archive $SHA iOS") tar -cf - iOS/ExportOptionsTestFlight.plist ;;
  *) exit 1 ;;
esac
""")
        stub("xcodegen", """
echo private-marker >&2
[[ $1 == generate && $PWD != "$HOME/iOS" && $MODE != generate ]]
if [[ $MODE == drift ]]; then touch changed; fi
""")
        stub("codesign", """
echo private-marker
[[ $* == *"--verify --deep --strict"* && $* == *"com.tava.TAVAttendance"* ]]
if [[ $* == *xcarchive/* ]]; then [[ $MODE != unsigned ]]; else [[ $MODE != resigned ]]; fi
""")
        stub("xcodebuild", """
import os, plistlib, sys, zipfile
from pathlib import Path
print("private-marker")
print("private-marker", file=sys.stderr)
home, mode = Path.home(), os.environ["MODE"]
action = sys.argv[1]
def value(name):
    return Path(sys.argv[sys.argv.index(name) + 1])
assert "TAVA_DB_URL" not in os.environ and "-allowProvisioningUpdates" not in sys.argv
info = dict(CFBundleIdentifier="com.tava.TAVAttendance", CFBundleShortVersionString="1.2.3",
            CFBundleVersion="12", SUPABASE_ANON_KEY=os.environ["PUBLIC"])
if action == "archive":
    (home / "built").touch()
    assert value("-configuration").name == "Release" and "-onlyUsePackageVersionsFromResolvedFile" in sys.argv
    assert Path.cwd() != home / "iOS" and mode != "archive"
    if mode == "bundle": info["CFBundleIdentifier"] = "other"
    if mode == "version": info["CFBundleShortVersionString"] = "1.2.4"
    if mode == "key": info["SUPABASE_ANON_KEY"] = "private-marker"
    app = value("-archivePath") / "Products/Applications/TAVAttendance.app"
    app.mkdir(parents=True)
    (app / "Info.plist").write_bytes(plistlib.dumps(info))
else:
    assert action == "-exportArchive" and mode != "export"
    assert plistlib.loads(value("-exportOptionsPlist").read_bytes())["destination"] == "export"
    if mode == "build": info["CFBundleVersion"] = "13"
    if mode == "export-key": info["SUPABASE_ANON_KEY"] = "private-marker"
    export = value("-exportPath")
    export.mkdir()
    with zipfile.ZipFile(export / "TAVAttendance.ipa", "w") as z:
        z.writestr("Payload/TAVAttendance.app/Info.plist", plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
""", "/usr/bin/env python3")

    def archive(self, *args, mode="", **env):
        result = subprocess.run(
            ["scripts/archive-ios.sh", *args], cwd=self.root, capture_output=True, text=True,
            env={"PATH": f"{self.root}:/usr/bin:/bin", "HOME": str(self.root), "SHA": SHA,
                 "MODE": mode, "PUBLIC": PUBLIC, "TAVA_DB_URL": "private-marker", **env},
        )
        self.assertNotIn("private-marker", result.stdout + result.stderr)
        if result.returncode:
            self.assertEqual(list(self.root.glob("TAVA-iOS.*")), [])
        return result

    def test_private_verified_export(self):
        result = self.archive()
        self.assertEqual(result.returncode, 0, result.stderr)
        out, = self.root.glob("TAVA-iOS.*")
        self.assertEqual(out.stat().st_mode & 0o077, 0)
        self.assertFalse((out / "work").exists())
        self.assertTrue((out / "TAVAttendance.xcarchive").is_dir())
        digest = hashlib.sha256((out / "export/TAVAttendance.ipa").read_bytes()).hexdigest()
        self.assertEqual((out / "manifest.txt").read_text(),
                         f"commit {SHA}\nversion 1.2.3\nbuild 12\n{digest}  export/TAVAttendance.ipa\n")
        self.assertEqual((self.root / "checks").read_text().splitlines(), ["main", "mobile", "recheck"])

    def test_rejects_overrides_and_unsafe_settings_before_build(self):
        self.assertNotEqual(self.archive("-allowProvisioningUpdates").returncode, 0)
        self.assertNotEqual(self.archive(XCODE_XCCONFIG_FILE="other").returncode, 0)
        config = self.root / "iOS/Config.xcconfig"
        original = config.read_text()
        for invalid in (f"{ANON} = private-marker", original + "CODE_SIGN_STYLE = Automatic"):
            config.write_text(invalid)
            self.assertNotEqual(self.archive().returncode, 0)
        config.write_text(original)
        plist = self.root / "iOS/ExportOptionsTestFlight.plist"
        options = plistlib.loads(plist.read_bytes())
        for change in (dict(destination="upload"), dict(method="debugging"), dict(teamID="other"),
                       dict(provisioningProfiles={"other": "profile"}), dict(uploadSymbols=True)):
            with self.subTest(change=change):
                plist.write_bytes(plistlib.dumps({**options, **change}))
                self.assertNotEqual(self.archive().returncode, 0)
        self.assertFalse((self.root / "built").exists())

    def test_rejects_failed_checks_and_invalid_artifacts(self):
        for mode in ("main", "mobile", "spec", "generate", "drift", "archive", "bundle", "version", "key",
                     "unsigned", "export", "resigned", "build", "export-key", "recheck", "moved"):
            with self.subTest(mode=mode):
                self.assertNotEqual(self.archive(mode=mode).returncode, 0)
                if mode in ("main", "mobile", "spec", "generate", "drift"):
                    self.assertFalse((self.root / "built").exists())
