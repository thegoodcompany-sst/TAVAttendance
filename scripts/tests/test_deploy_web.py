from contextlib import redirect_stdout
from io import BytesIO, StringIO
import json
import os
import tarfile
import unittest
from unittest.mock import patch

from scripts import deploy_web, preflight


SHA = "a" * 40
DB = "postgresql://" + "test." + preflight.SUPABASE_HOST.split(".")[0] + ":placeholder@ci.pooler.supabase.com/postgres"


class WebDeployTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.fail_at = None

        def check(step, result=None):
            self.calls.append(step)
            if self.fail_at == len(self.calls):
                raise preflight.CheckFailed(step)
            return result

        def command(program, *args, **kwargs):
            if program == "git":
                self.assertEqual(args[0], "archive")
                self.assertEqual(args[3:], (SHA, "web", "Android/app/src", "iOS/TAVAttendance"))
                with tarfile.open(args[2].removeprefix("--output="), "w") as archive:
                    for path in ("web/web.ts", "Android/app/src/query.kt", "iOS/TAVAttendance/query.swift"):
                        info = tarfile.TarInfo(path)
                        info.size = 6
                        archive.addfile(info, BytesIO(b"source"))
                return check("snapshot")
            if program == "bun":
                self.assertNotIn("TAVA_DB_URL", kwargs["env"])
                self.assertTrue((kwargs["cwd"].parent / "iOS/TAVAttendance/query.swift").is_file())
                self.assertTrue((kwargs["cwd"].parent / "Android/app/src/query.kt").is_file())
                (kwargs["cwd"] / "local.config").write_text("never publish")
                return check("bun " + " ".join(args))
            if program == "vercel":
                self.assertEqual(args[:5], ("deploy", "--prod", "--yes", "--project", "expected"))
                self.assertIn(f"sourceCommit={SHA}", args)
                self.assertEqual([p.name for p in kwargs["cwd"].iterdir()], ["web.ts"])
                return check("deploy", json.dumps({"deployment": {
                    "id": "dpl_one", "url": "https://tava-one.vercel.app",
                    "readyState": "READY", "target": "production",
                }}))
            self.assertEqual(kwargs["env"]["TAVA_DB_URL"], DB)
            return check(program)

        for item in (
            patch.dict(os.environ, {"TAVA_DB_URL": DB}),
            patch.object(preflight, "command", side_effect=command),
            patch.object(preflight, "check_main", side_effect=lambda: check("main", SHA)),
            patch.object(preflight, "check_vercel", side_effect=lambda: check("project", "expected")),
            patch.object(preflight, "check_alias", side_effect=lambda *args: check(args)),
            patch.object(preflight, "check_smoke", side_effect=lambda: check("smoke")),
        ):
            item.start()
            self.addCleanup(item.stop)

    def test_only_publishes_the_verified_tree_and_stops_at_every_failure(self):
        with redirect_stdout(StringIO()):
            deploy_web.deploy(SHA)
            success = self.calls
            self.assertEqual(success[-3:], ["deploy", ("expected", "dpl_one"), "smoke"])
            self.assertEqual(success[:4], ["main", "project", "scripts/drift-check.sh", "scripts/prod-psql.py"])
            self.assertIn("bun audit --audit-level=high", success)
            self.assertIn("bun run build", success)
            for index in range(1, len(success) + 1):
                self.calls = []
                self.fail_at = index
                with self.subTest(index=index), self.assertRaises(preflight.CheckFailed):
                    deploy_web.deploy(SHA)
                self.assertEqual(self.calls, success[:index])

    def test_wrong_commit_or_database_cannot_reach_publication(self):
        for sha, db in [(SHA[:7], DB), ("b" * 40, DB), (SHA, ""), (SHA, DB.replace("test.", "other.user"))]:
            with self.subTest(sha=sha), patch.dict(os.environ, {"TAVA_DB_URL": db}), self.assertRaises(preflight.CheckFailed):
                deploy_web.deploy(sha)
        self.assertNotIn("deploy", self.calls)
