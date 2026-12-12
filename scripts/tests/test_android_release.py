"""Exercise the disposable release check without an SDK or a Gradle build."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class AndroidReleaseTests(unittest.TestCase):
    def test_isolated_build_and_failure_paths(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            script = Path(__file__).resolve().parents[1] / "check-android-release.sh"
            (root / "scripts").mkdir()
            shutil.copy(script, root / "scripts")
            android = root / "Android"
            (android / "gradle").mkdir(parents=True)
            (android / "app/src/release").mkdir(parents=True)
            for name in ("gradle.properties", "build.gradle.kts", "settings.gradle.kts",
                         "app/build.gradle.kts", "app/proguard-rules.pro"):
                (android / name).touch()
            configs = ["secrets.properties", "app/google-services.json",
                       "app/src/release/google-services.json"]
            for name in configs:
                (android / name).write_text("private-marker")
            (root / "keytool").write_text('#!/bin/sh\necho stub > "$KEYSTORE_FILE"\n')
            (root / "keytool").chmod(0o700)
            wrapper = android / "gradlew"
            wrapper.write_text("""#!/bin/bash
set -eu
[[ $1 == :app:assembleRelease && $PWD == "$TMPDIR/"* ]]
[[ ! -e secrets.properties && ! -e app/src/release/google-services.json ]]
grep -q ci-placeholder app/google-services.json
[[ $SUPABASE_PROJECT_URL == https://example.invalid && $KEYSTORE_FILE == "$PWD/smoke.p12" ]]
[[ -s $KEYSTORE_FILE && $KEY_ALIAS == smoke ]]
echo private-marker >&2
[[ $MODE != fail ]] || exit 42
mkdir -p app/build/outputs/{apk,mapping}/release
echo apk > app/build/outputs/apk/release/app-release.apk
if [[ $MODE == pass ]]; then echo map > app/build/outputs/mapping/release/mapping.txt; fi
""")
            wrapper.chmod(0o700)
            scratch = root / "scratch"
            scratch.mkdir()
            for mode, expected in [("pass", 0), ("fail", 42), ("missing-map", 1)]:
                with self.subTest(mode=mode):
                    result = subprocess.run(
                        ["../scripts/check-android-release.sh"], cwd=android,
                        env={"PATH": f"{root}:/usr/bin:/bin", "TMPDIR": str(scratch),
                             "MODE": mode, "KEYSTORE_FILE": "private-marker"},
                        capture_output=True, text=True,
                    )
                    self.assertNotIn("private-marker", result.stdout + result.stderr)
                    self.assertEqual(result.returncode, expected, result.stderr)
                    self.assertEqual(list(scratch.iterdir()), [])
                    for name in configs:
                        self.assertEqual((android / name).read_text(), "private-marker")
