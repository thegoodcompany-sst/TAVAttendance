"""Offline review checks against disposable Git commits."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / "scripts/check-reviewed-sql.py"
NAME = "001_initial.sql"
SQL = b"CREATE VIEW example AS SELECT 1;\r\n"
DIGEST = hashlib.sha256(SQL).hexdigest()


class ReviewedSQLTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.folder = self.root / "supabase/migrations"
        (self.folder / "down").mkdir(parents=True)
        self.file = self.folder / NAME
        self.file.write_bytes(SQL)
        (self.folder / "down" / NAME).write_text("DROP VIEW example;")
        self.git("init", "-q")
        self.git("config", "core.autocrlf", "false")
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "commit", "--no-gpg-sign", "-qm", "fixture")
        self.sha = self.git("rev-parse", "HEAD")

    def check(self, *args, error=None):
        result = subprocess.run([sys.executable, CHECK, *args], cwd=self.root,
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 1 if error else 0, result.stderr)
        if error:
            self.assertIn(error, result.stderr)
            self.assertFalse(result.stdout)
        return result.stdout

    def test_manifest_and_verification_are_byte_exact_and_forward_only(self):
        self.assertEqual(json.loads(self.check("manifest", self.sha)), {
            "commit": self.sha, "files": {NAME: {"sha256": DIGEST, "later_changes": []}},
        })
        self.check("verify", self.sha, NAME, DIGEST)
        self.check("verify", self.sha, NAME, "0" * 64, error="SHA-256")
        for name in ("down/" + NAME, "../" + NAME, str(self.file), "001", "./" + NAME):
            self.check("verify", self.sha, name, DIGEST, error="basename")
        changed = SQL.replace(b"\r\n", b"\n")
        self.file.write_bytes(changed)
        self.check("verify", self.sha, NAME, hashlib.sha256(changed).hexdigest(), error="Git blob")

    def test_stale_commit_or_unreviewed_additions_cannot_hide_later_definitions(self):
        old = self.sha
        (self.folder / "002_new.sql").write_text("DROP VIEW public.example;")
        self.check("verify", old, NAME, DIGEST, error="set differs")
        self.commit()
        for ref in (old, self.sha[:12], "HEAD"):
            self.check("manifest", ref, error="reviewed commit")
        self.check("verify", self.sha, NAME, DIGEST, error="002_new.sql")
        (self.folder / "002_duplicate.sql").write_text("SELECT 1;")
        self.commit()
        self.check("manifest", self.sha, error="Ambiguous")

    def test_symlinks_are_rejected_even_when_bytes_match(self):
        target = self.root / "outside.sql"
        self.file.rename(target)
        self.file.symlink_to(target)
        self.check("verify", self.sha, NAME, DIGEST, error="regular file")
        self.commit()
        self.check("manifest", self.sha, error="regular committed")

    def test_redirected_directory_is_rejected(self):
        target = self.root / "outside"
        self.folder.rename(target)
        self.folder.symlink_to(target)
        self.check("manifest", self.sha, error="symlink")

    def test_replacement_checks_respect_schema_and_ignore_comments_and_quoted_sql(self):
        (self.folder / "002_new.sql").write_text("""
            -- DROP VIEW example;
            SELECT $$CREATE OR REPLACE VIEW example AS SELECT 2$$;
            CREATE VIEW private.example AS SELECT 3;
        """)
        self.commit()
        self.check("verify", self.sha, NAME, DIGEST)
        (self.folder / "003_replace.sql").write_text(
            'CREATE OR REPLACE VIEW public."example" AS SELECT 2;'
        )
        self.commit()
        self.check("verify", self.sha, NAME, DIGEST, error="003_replace.sql")

    def test_ordered_replay_manifest_reports_real_backfill_hazards(self):
        names = {}
        for number in range(58, 64):
            source, = (ROOT / "supabase/migrations").glob(f"{number:03d}_*.sql")
            names[number] = source.name
            shutil.copyfile(source, self.folder / source.name)
        self.commit()
        files = json.loads(self.check("manifest", self.sha))["files"]
        for number, later in [(58, [60]), (59, [61, 63]), (60, [62]), (61, []), (63, [])]:
            entry = files[names[number]]
            self.assertEqual(entry["later_changes"], [names[n] for n in later])
            error = "both 061 and 063" if number == 59 else names[later[0]] if later else None
            self.check("verify", self.sha, names[number], entry["sha256"], error=error)
