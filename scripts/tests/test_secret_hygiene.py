"""Offline production gate and staged-secret checks using only synthetic data."""

from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[2]
MARKER = "never-show-this-marker"
TOKEN = MARKER + "@+:/%"
URI = f"postgresql://role%2Epool:{quote(TOKEN, safe='')}@pool.invalid:6543/app?sslmode=require"
ANON = "SUPABASE_ANON_KEY"
SERVICE = "SUPABASE_SERVICE_ROLE_KEY"


class ProductionGateTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        self.env = {"PATH": f"{folder}:/usr/bin:/bin", "HOME": str(folder), "TAVA_DB_URL": URI}
        self.executed = folder / "executed"
        psql = folder / "psql"
        psql.write_text(f"""#!/bin/sh
set -eu
touch "$HOME/executed"
case "$*" in *{MARKER}*|*postgresql://*) exit 90;; esac
[ -z "${{TAVA_DB_URL+x}}" ] && [ "$PGPASSWORD" = '{TOKEN}' ] || exit 91
[ "$PGHOST:$PGPORT/$PGDATABASE" = pool.invalid:6543/app ] || exit 92
[ "$PGUSER" = role.pool ] && [ "$PGSSLMODE" = require ] || exit 93
[ "$PGOPTIONS" = "-c default_transaction_read_only=on" ] || exit 95
[ "$1 $2 $3 $4" = "-X -w -v ON_ERROR_STOP=1" ] || exit 94
if [ "$5" = "-f" ]; then
  echo "$PGPASSWORD"
  echo "psql:scripts/prod-security-check.sql:42: $PGPASSWORD" >&2
  exit 3
fi
echo schema-result
""")
        psql.chmod(0o700)
        node = folder / "node"
        node.write_text("""#!/bin/sh
test -z "${TAVA_DB_URL+x}" && test "$(cat "$2")" = schema-result
""")
        node.chmod(0o700)

    def run_gate(self, *args):
        result = subprocess.run(args, env=self.env, capture_output=True, text=True, cwd=ROOT)
        self.assertNotIn(MARKER, result.stdout + result.stderr)
        return result

    def test_drift_uses_decoded_libpq_fields_and_keeps_uri_out_of_node(self):
        result = self.run_gate("bash", "-x", "scripts/drift-check.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.executed.exists())

    def test_sql_error_preserves_location_without_raw_output(self):
        result = self.run_gate("scripts/prod-psql.py", "-f", "scripts/prod-security-check.sql")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("line 42", result.stderr)
        self.assertIn("exit 3", result.stderr)

    def test_only_the_two_read_only_checks_are_available(self):
        for args in [["-c", "SELECT 1"], ["-f", "unreviewed.sql"]]:
            self.assertNotEqual(self.run_gate("scripts/prod-psql.py", *args).returncode, 0)
            self.assertFalse(self.executed.exists())

    def test_invalid_uri_never_falls_back_to_local_database(self):
        for uri in ["", MARKER, URI.replace("6543", MARKER), URI + "&host=other",
                    URI.replace("%40", "%XX"), URI.replace("pool.invalid", "")]:
            self.env["TAVA_DB_URL"] = uri
            result = self.run_gate("scripts/drift-check.sh")
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(self.executed.exists())


class SecretHookTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.env = {"HOME": str(self.repo), "PATH": str(self.repo), "GIT_CONFIG_NOSYSTEM": "1"}
        for tool in ["awk", "bash", "git"]:
            (self.repo / tool).symlink_to(shutil.which(tool))
        self.git("init", "-q")

    def git(self, *args):
        subprocess.run(["git", *args], env=self.env, cwd=self.repo, check=True)

    def check_hook(self, content, blocked):
        path = self.repo / "sample"
        path.write_text(content + "\n")
        self.git("add", "sample")
        path.write_text("unstaged\n")
        self.assert_hook(blocked)

    def assert_hook(self, blocked):
        result = subprocess.run([ROOT / ".githooks/pre-commit"], env=self.env, cwd=self.repo,
                                capture_output=True, text=True)
        self.assertNotIn(MARKER, result.stdout + result.stderr)
        self.assertEqual(result.returncode, 1 if blocked else 0, result.stderr)

    def test_private_files_are_blocked_without_printing_paths(self):
        for filename in [
            f"signing/{MARKER}.P12", "AuthKey_example.p8", "release.keystore",
            "Android/app/google-services.json", "Android/app/core/SupabaseConfig.kt",
            "web/.env.local", "web/.env.production.local", "station/.env", ".env",
            ".env.production", "web/.env.development", "nested/.env.test",
            ".dev.vars", "web/.dev.vars", "nested/.DEV.VARS.preview",
            f"space and\nnewline/{MARKER}/.dev.vars.staging",
        ]:
            with self.subTest(filename=filename):
                path = self.repo / filename
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"\0\0\xff\0")
                self.git("add", "-f", filename)
                self.assert_hook(True)
                self.git("rm", "--cached", "-q", filename)

    def test_environment_examples_can_be_staged(self):
        for filename in [
            ".env.example", "web/.env.local.example", "nested/.env.sample",
            ".dev.vars.example", "web/.dev.vars.staging.example", ".dev.vars.template",
        ]:
            path = self.repo / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
            self.git("add", "-f", filename)
        self.assert_hook(False)

    def test_staged_credentials_are_blocked_even_in_column_one(self):
        for text in [f"{ANON}={MARKER}", f"{SERVICE} = {MARKER}",
                     f"export NEXT_PUBLIC_{ANON}={MARKER}",
                     "eyJ" + MARKER * 2 + "." + MARKER * 2,
                     "Password: " + MARKER, URI]:
            self.check_hook(text, True)

    def test_documented_examples_and_interpolation_are_allowed(self):
        for text in [f"{ANON} = your-anon-key-here",
                     "password: placeholder", SERVICE + "=${SERVICE_KEY}"]:
            self.check_hook(text, False)

    def test_field_reads_and_forwarding_are_distinct_from_literal_passwords(self):
        assignment = "const password" + " = "
        self.check_hook("const entered = form.get('password')", False)
        self.check_hook("signIn({ password: entered })", False)
        self.check_hook(assignment + f"'{MARKER}'", True)
        self.check_hook("signIn(password: " + "password)", False)
        self.check_hook("signIn(password: " + f'"{MARKER}")', True)
