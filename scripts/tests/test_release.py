"""Exercise the offline mobile release CLI in disposable local repositories."""

import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


MARKER = "private-marker"
LEDGER = "RELEASE_NOTES.md"
PLIST = "iOS/TAVAttendance/Info.plist"
PROJECT = "iOS/TAVAttendance.xcodeproj/project.pbxproj"
HISTORY = f"## 1.1 — 2026-07-16\n\n- {MARKER}\n"
PENDING = f"# Notes\n\n## Unreleased\n\n- {MARKER}\n\n" + HISTORY
RELEASED = PENDING.replace("- ", "## 1.2.0 — 2026-08-17\n\n- ", 1)
CONFIG = """
    buildSettings = {
        INFOPLIST_FILE = "TAVAttendance/Info.plist";
        PRODUCT_BUNDLE_IDENTIFIER = com.tava.TAVAttendance;
    };
    name = %s;
"""


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {"HOME": str(self.root), "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1"}
        scripts = self.root / "scripts"
        scripts.mkdir()
        for name in ("preflight.py", "check-release.py"):
            shutil.copy(Path(__file__).resolve().parents[1] / name, scripts)
        self.git("init", "-q")
        self.git("config", "user.name", MARKER)
        self.git("config", "user.email", "test@example.invalid")
        self.write(PROJECT, CONFIG % "Debug" + CONFIG % "Release")
        self.write(LEDGER, PENDING)
        self.write("Android/release-notes.txt", "Earlier release")
        self.versions("1.1.0", 5, 18)
        self.base = self.commit("release: " + MARKER)

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True, env=self.env).strip()

    def commit(self, subject):
        self.git("add", ".")
        self.git("commit", "-qm", subject)
        return self.git("rev-parse", "HEAD")

    def versions(self, version, android, ios):
        self.write("Android/app/build.gradle.kts", f'versionName = "{version}"\nversionCode = {android}\n')
        self.write("iOS/project.yml", f'CFBundleShortVersionString: "{version}"\nCFBundleVersion: "{ios}"\n')
        self.write(PLIST, plistlib.dumps({
            "CFBundleShortVersionString": version, "CFBundleVersion": str(ios)
        }).decode())

    def prepare(self, ledger=RELEASED, notes="TAVA Attendance — v1.2.0 (build 6)\n" + MARKER):
        self.versions("1.2.0", 6, 19)
        self.write(LEDGER, ledger)
        self.write("Android/release-notes.txt", notes)

    def check(self, *args, error=None):
        result = subprocess.run([sys.executable, "-B", "scripts/check-release.py", *args],
                                cwd=self.root, text=True, capture_output=True, env=self.env)
        output = result.stdout + result.stderr
        self.assertNotIn(MARKER, output)
        self.assertNotIn("Traceback", output)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, output)
        return output

    def verify(self, error=None, version="1.2.0"):
        return self.check("verify", "--version", version, "--base", self.base, error=error)

    def test_product_changes_require_updated_unreleased_notes(self):
        args = ("changes", "--base", self.base)
        self.write("web/lib/query.test.ts", MARKER)
        self.write("web/lib/query.spec.ts", MARKER)
        self.write("web/lib/__tests__/query.ts", MARKER)
        self.write("web/lib/types.d.ts", MARKER)
        self.commit("test coverage")
        self.check(*args)
        self.write("web/lib/query.ts", MARKER)
        self.commit("product change")
        self.check(*args, error="Record product changes")
        self.write(LEDGER, PENDING + "\n- Editing history doesn't count.\n")
        self.check(*args, error="Record product changes")
        self.write(LEDGER, PENDING.replace(MARKER, "new entry", 1))
        self.check(*args)

    def test_web_entrypoints_require_notes(self):
        for name in ["proxy.ts", "next.config.ts", "instrumentation-client.ts", "vercel.json"]:
            with self.subTest(name=name):
                path = "web/" + name
                self.write(path, MARKER)
                self.commit("change entry point")
                self.check("changes", "--base", self.base, error="Record product changes")
                self.git("rm", path)

    def test_release_rollover_counts_as_new_notes(self):
        self.prepare()
        self.commit("release: 1.2.0")
        self.check("changes", "--base", self.base)

    def test_intake_reports_changes_without_notes_subjects_or_private_data(self):
        self.write("iOS/Committed.swift", MARKER)
        self.commit(f"{MARKER}\n\nrelease: body only")
        self.write("iOS/Committed.swift", "pending")
        self.write("Android/Staged.kt", MARKER)
        self.git("add", "Android/Staged.kt")
        self.write("Android/New.kt", MARKER)
        self.write(f"Android/{MARKER}.csv", MARKER)
        self.write(f"Android/bad\n{MARKER}.kt", MARKER)
        before = self.git("status", "--porcelain")
        report = self.check("intake")
        self.assertEqual(before, self.git("status", "--porcelain"))
        for expected in [self.base, "Unreleased bullets (1)", "Commits since release (1)",
                         "Committed files (1)", "Pending tracked files (2)", "Untracked files (3)",
                         "iOS/Committed.swift", "Android/Staged.kt", "Android/New.kt"]:
            self.assertIn(expected, report)

    def test_snapshot_needs_explicit_inputs_and_committed_files(self):
        self.prepare()
        self.check("verify", error="--version")
        self.check("verify", "--version", "1.2.0", error="--base")
        self.check("verify", "--version", "1.2.0", "--base", MARKER, error="git rev-parse")
        self.commit("release: 1.2.0")
        self.write("web/unrelated.ts", MARKER)
        self.assertIn("Verified local mobile release", self.verify())
        self.verify("Marketing versions", version="1.2")
        self.write(LEDGER, PENDING)
        self.verify("Commit all release inputs")
        self.git("add", LEDGER)
        self.write(LEDGER, RELEASED)
        self.verify("Commit all release inputs")

    def test_next_intake_can_find_the_release_commit(self):
        self.prepare()
        self.commit("notes update")
        self.verify("release commit subject")

    def test_both_counters_increment_from_their_own_base(self):
        for android, ios in [(5, 19), (7, 19), (6, 18), (6, 20)]:
            with self.subTest(android=android, ios=ios):
                self.prepare()
                self.versions("1.2.0", android, ios)
                self.commit("release: 1.2.0")
                self.verify("Increment each")

    def test_ledger_requires_empty_unreleased_one_dated_entry_and_unchanged_history(self):
        for ledger, error in [
            (PENDING, "Leave Unreleased empty"),
            (RELEASED.replace("1.2.0", "1.2.1"), "VERSION"),
            (RELEASED.replace("08-17", "02-31"), "Invalid release date"),
            (RELEASED.replace(f"- {MARKER}", "", 1), "new release section is empty"),
            (RELEASED.replace(HISTORY, ""), "Preserve earlier"),
            (RELEASED.rstrip(), "Preserve earlier"),
            (RELEASED + "## Unreleased\n", "single leading"),
        ]:
            with self.subTest(error=error):
                self.prepare(ledger)
                self.commit("release: 1.2.0")
                self.verify(error)

    def test_android_notes_must_change(self):
        for notes in ["  ", "Earlier release\n", "v1.2.0 (build 5)", "v1.1.0 (build 6)",
                      "release\nv1.2.0 (build 6)"]:
            self.prepare(notes=notes)
            self.commit("release: 1.2.0")
            self.verify("Android/release-notes.txt")

    def test_requires_generated_plist_and_both_app_configurations(self):
        self.prepare()
        self.git("restore", PLIST)
        self.commit("release: 1.2.0")
        self.verify("Regenerate")
        self.prepare()
        self.write(PROJECT, CONFIG % "Debug" + (CONFIG % "Release").replace("TAVAttendance/", "LayoutLab/"))
        self.commit("release: 1.2.0")
        self.verify("generated Release")
        self.write(PLIST, MARKER)
        self.commit("release: 1.2.0")
        self.verify("Cannot read")
