"""Offline release checks with simulated GitHub, Vercel and HTTPS responses."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import preflight


SHA = "a" * 40
SECRET = "sensitive-output-must-stay-hidden"


class PreflightTests(unittest.TestCase):
    def check(self, *args, success):
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            status = preflight.main(args)
        self.assertNotIn(SECRET, output.getvalue())
        self.assertEqual(status, 0 if success else 1, output.getvalue())
        return output.getvalue()

    def test_main_requires_clean_protected_tip_and_latest_success_for_all_workflows(self):
        branch = {"protected": True, "commit": {"sha": SHA}}
        run = dict(head_branch="main", head_sha=SHA, event="push",
                   run_number=1, status="completed", conclusion="success")
        ci = {"workflow_runs": [run]}
        remote = {"workflow_runs": [dict(run, event="workflow_dispatch")]}
        advisors = {"workflow_runs": [dict(run, event="schedule")]}
        for local, tip, first, second, success in [
            ("", branch, ci, remote, True),
            (SECRET, branch, ci, remote, False),
            ("", dict(branch, protected=False), ci, remote, False),
            ("", dict(branch, commit={"sha": "b" * 40}), ci, remote, False),
            ("", branch, {"workflow_runs": []}, remote, False),
            ("", branch, ci, {"workflow_runs": []}, False),
        ]:
            with self.subTest(tip=tip, success=success), patch.object(
                preflight, "command", side_effect=["main", local, SHA]
            ), patch.object(preflight, "github", side_effect=[tip, first, second, advisors]) as api:
                self.check("main", success=success)
                if success:
                    self.assertEqual(
                        [call.args[0] for call in api.call_args_list],
                        ["branches/main", f"actions/workflows/ci.yml/runs?branch=main&head_sha={SHA}",
                         f"actions/workflows/remote-security.yml/runs?branch=main&head_sha={SHA}",
                         f"actions/workflows/advisors.yml/runs?branch=main&head_sha={SHA}"],
                    )
        for invalid in [
            [dict(run, event="pull_request")], [dict(run, head_branch="other")],
            [dict(run, head_sha="b" * 40)], [dict(run, status="in_progress")],
            [dict(run, conclusion="failure", run_number=2), run],
        ]:
            with self.subTest(invalid=invalid), patch.object(
                preflight, "command", side_effect=["main", "", SHA]
            ), patch.object(preflight, "github", side_effect=[branch, ci, {"workflow_runs": invalid}]):
                self.check("main", success=False)

        for result, success in [
            (remote, True), (ci, False), ({"workflow_runs": []}, False),
            ({"workflow_runs": [dict(run, event="workflow_dispatch", run_number=2, conclusion="failure"),
                                 *advisors["workflow_runs"]]}, False),
        ]:
            with self.subTest(advisors=result), patch.object(
                preflight, "command", side_effect=["main", "", SHA]
            ), patch.object(preflight, "github", side_effect=[branch, ci, remote, result]):
                self.check("main", success=success)

    def test_web_rejects_wrong_project_or_missing_production_keys(self):
        project = {"name": "tava-dashboard", "id": "project_id"}
        alias = {"projectId": project["id"], "id": "dpl_latest", "target": "production", "readyState": "READY"}
        keys = [{"key": key, "target": ["production"], "value": SECRET} for key in [
            "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SITE_URL"
        ]]
        with TemporaryDirectory() as tmp, patch.object(preflight, "ROOT", Path(tmp)), patch.object(
            preflight, "check_main"
        ) as main:
            web = Path(tmp) / "web"
            (web / ".vercel").mkdir(parents=True)
            (web / ".vercel/project.json").write_text(json.dumps({"projectId": project["id"]}))
            for binding, envs, success in [
                (project, keys, True),
                (dict(project, name=SECRET), keys, False),
                (dict(project, rootDirectory="web"), keys, False),
                (dict(project, id="different"), keys, False),
                (project, [dict(keys[0], target=["preview"]), *keys[1:]], False),
                (project, [dict(keys[0], target="preproduction"), *keys[1:]], False),
            ]:
                with self.subTest(success=success), patch.object(
                    preflight, "command", side_effect=[
                        json.dumps(binding), json.dumps(alias), json.dumps({"envs": envs}),
                    ]
                ) as cli:
                    self.check("web", success=success)
                    main.assert_called()
                    if success:
                        cli.assert_called_with("vercel", "env", "ls", "production", "--format", "json", cwd=web)

    def test_alias_is_ready_in_expected_project_and_switches_to_the_expected_deployment(self):
        deployment = dict(projectId="tava", id="new", target="production", readyState="READY")
        with patch.object(preflight, "command", return_value=json.dumps(deployment)):
            self.assertEqual(preflight.check_alias("tava", "new"), "new")
        for invalid in [
            {"projectId": "other"}, {"target": "preview"}, {"readyState": "ERROR"}, {"id": "previous"}
        ]:
            with self.subTest(invalid), patch.object(
                preflight, "command", return_value=json.dumps(deployment | invalid)
            ), self.assertRaises(preflight.CheckFailed):
                preflight.check_alias("tava", "new")

    def test_failed_commands_do_not_echo_output(self):
        error = subprocess.CalledProcessError(1, "gh", output=SECRET, stderr=SECRET)
        with patch.object(preflight.subprocess, "run", side_effect=error):
            self.check("main", success=False)

    def test_smoke_rejects_insecure_headers_and_redirects(self):
        host = preflight.SUPABASE_HOST
        csp = f"img-src 'self' https://{host}; connect-src 'self' https://{host} wss://{host}"
        headers = {
            "Content-Security-Policy": csp,
            "X-Frame-Options": "DENY",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Opener-Policy": "same-origin",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Strict-Transport-Security": "max-age=63072000",
            "Permissions-Policy": "camera=()",
        }
        for changes, login, privacy, location, success in [
            ({}, 200, 200, "/login", True),
            ({}, 302, 200, "/login", False),
            ({}, 200, 307, "/login", False),
            ({}, 200, 200, "https://example.org/login", False),
            ({"Strict-Transport-Security": "max-age=0"}, 200, 200, "/login", False),
            ({"Content-Security-Policy": csp + " *"}, 200, 200, "/login", False),
            ({"Content-Security-Policy": csp.replace(host, "other.supabase.co")}, 200, 200, "/login", False),
            ({"Content-Security-Policy": csp.replace("wss://", "ws://")}, 200, 200, "/login", False),
            ({"Content-Security-Policy": csp.replace("img-src", "img-src blob: data:")}, 200, 200, "/login", True),
            ({"Content-Security-Policy": csp.replace("img-src", "img-src https:")}, 200, 200, "/login", False),
            ({"Content-Security-Policy": csp.replace("img-src", "img-src https://other.invalid")}, 200, 200, "/login", False),
            *[({key: ""}, 200, 200, "/login", False) for key in headers],
        ]:
            routes = {
                "/login": (login, {**headers, **changes, "Set-Cookie": SECRET}),
                "/privacy": (privacy, {}),
                "/": (307, {"Location": location}),
            }
            with self.subTest(changes=changes), patch.object(preflight, "get", side_effect=routes.__getitem__):
                self.check("smoke", success=success)

    def test_mobile_versions_and_independent_build_numbers(self):
        android = 'versionName = "1.2.3"\nversionCode = 12'
        ios = 'CFBundleShortVersionString: "1.2.3"\nCFBundleVersion: "25"'
        for version, source, base, success in [
            ("1.2.3", ios, "24", True),
            ("1.2.4", ios, "24", False),
            ("1.2.3", ios.replace("1.2.3", "1.2.4"), "24", False),
            ("1.2.3", ios[:-1], "24", False),
            ("1.2.3", ios, "23", False),
        ]:
            with self.subTest(version=version, base=base), patch.object(
                Path, "read_text", side_effect=[android, source]
            ), patch.object(preflight, "command", side_effect=[SHA, android.replace("12", "11"), ios.replace("25", base)]):
                self.check("mobile", "--version", version, "--base", "HEAD", success=success)
