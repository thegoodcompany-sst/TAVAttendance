"""Exercise Android distribution in a temporary checkout with offline tools."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class AndroidDistributionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = root = Path(tmp.name)
        (root / "Android").mkdir()
        (root / "scripts").mkdir()
        (root / "scratch").mkdir()
        repo = Path(__file__).resolve().parents[2]
        shutil.copy(repo / "Android/distribute.sh", root / "Android")
        (root / "Android/release-notes.txt").write_text("TAVA Attendance — v1.2.3 (build 7)\n")
        (root / "scripts/check-client-config.py").write_text("""
import os, sys
assert sys.argv[1:] == ["--android", "secrets.properties"]
sys.exit(os.environ["MODE"] == "key")
""")
        (root / "scripts/preflight.py").write_text("""
import os, sys
from pathlib import Path
def mobile_versions():
    return ("1.2.3", 7, 28)
if __name__ == "__main__":
    check, = sys.argv[1:]
    if check == "main" and Path("built").exists():
        check = "recheck"
    with open("checks", "a") as log:
        print(check, file=log)
    sys.exit(check == os.environ["MODE"])
""")

        def stub(path, body):
            file = root / path
            file.write_text("#!/bin/bash\nset -eu\n" + body)
            file.chmod(0o700)

        stub("git", """
[[ $* == "rev-parse HEAD" ]]
if [[ $MODE == changed && -e built ]]; then echo new; else echo original; fi
""")
        stub("Android/gradlew", """
[[ $JAVA_HOME == /fixture/jdk && $* == *:app:assembleRelease* && $* == *:app:signingReport* ]]
touch built
echo private-marker >&2
echo 'Variant: debug'
echo 'Config: debug'
echo "SHA-256: $OTHER"
echo 'Variant: release'
echo 'Store: private-marker'
if [[ $MODE == debug ]]; then echo 'Config: debug'; else echo 'Config: release'; fi
echo "SHA-256: $REPORT"
[[ $MODE != build ]]
mkdir -p app/build/outputs/apk/release
echo verified > app/build/outputs/apk/release/app-release.apk
""")
        stub("apksigner", """
[[ $1 == verify && $2 == --print-certs && -s $3 ]]
echo private-marker >&2
echo "Signer #1 certificate SHA-256 digest: $CERT"
if [[ $MODE == multiple ]]; then echo "Signer #2 certificate SHA-256 digest: $OTHER"; fi
[[ $MODE != unsigned ]]
echo replaced > app/build/outputs/apk/release/app-release.apk
""")
        stub("aapt", """
[[ $1 == dump && $2 == badging && -s $3 ]]
echo "package: name='com.example.tavattendance' versionCode='$CODE' versionName='$VERSION' platformBuildVersionCode='37'"
""")
        stub("firebase", """
echo private-marker >&2
echo "$@" > uploaded
[[ $1 == appdistribution:distribute && $(cat "$2") == verified ]]
[[ $MODE != distribution ]]
""")

    def distribute(self, *args, **env):
        result = subprocess.run(
            ["Android/distribute.sh", *args], cwd=self.root, capture_output=True, text=True,
            env={"PATH": f"{self.root}:/usr/bin:/bin", "HOME": str(self.root),
                 "JAVA_HOME": "/fixture/jdk", "TMPDIR": str(self.root / "scratch"),
                 "MODE": "", "REPORT": ":".join(["AB"] * 32), "CERT": "ab" * 32,
                 "OTHER": "cd" * 32, "VERSION": "1.2.3", "CODE": "7", **env},
        )
        self.assertNotIn("private-marker", result.stdout + result.stderr)
        self.assertEqual(list((self.root / "scratch").iterdir()), [])
        return result

    def test_uploads_verified_copy_with_existing_app_id_precedence(self):
        for args, expected in [((), "environment"), (("explicit",), "explicit")]:
            result = self.distribute(*args, FIREBASE_APP_ID="environment")
            self.assertEqual(result.returncode, 0, result.stderr)
            upload = (self.root / "Android/uploaded").read_text()
            self.assertIn(f"--app {expected} --release-notes-file release-notes.txt --testers-file testers.txt", upload)
            (self.root / "Android/built").unlink()
        self.assertEqual((self.root / "Android/checks").read_text().splitlines(), ["main", "mobile", "recheck"] * 2)

    def test_rejects_unverified_releases_before_upload(self):
        for case in [
            {"MODE": "main"}, {"MODE": "mobile"}, {"MODE": "key"}, {"MODE": "build"}, {"MODE": "recheck"},
            {"MODE": "changed"}, {"MODE": "debug"}, {"MODE": "unsigned"}, {"MODE": "multiple"},
            {"CERT": "cd" * 32}, {"REPORT": "", "CERT": ""}, {"CODE": "8"}, {"VERSION": "1.2.4"},
        ]:
            with self.subTest(case=case):
                (self.root / "Android/built").unlink(missing_ok=True)
                self.assertNotEqual(self.distribute(**case).returncode, 0)
                self.assertFalse((self.root / "Android/uploaded").exists())
                if case.get("MODE") in {"main", "mobile", "key"}:
                    self.assertFalse((self.root / "Android/built").exists())

    def test_old_release_notes_block_the_upload(self):
        (self.root / "Android/release-notes.txt").write_text("TAVA Attendance — v1.2.3 (build 6)\n")
        self.assertNotEqual(self.distribute().returncode, 0)
        self.assertFalse((self.root / "Android/built").exists())

    def test_ambiguous_distribution_failure_is_reported_without_tester_details(self):
        result = self.distribute(MODE="distribution")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Check Firebase before retrying", result.stderr)
