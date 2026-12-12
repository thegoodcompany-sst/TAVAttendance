#!/usr/bin/env python3
"""Read-only release checks. No command uploads, publishes or changes versions."""

import argparse
from http.client import HTTPException, HTTPSConnection
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urljoin


ROOT = Path(__file__).resolve().parents[1]
REPO = "thegoodcompany-sst/TAVAttendance"
SITE_HOST = "dash.thegoodcompanysg.dev"
SUPABASE_HOST = "zgikcbsxzjgbigywxbbj.supabase.co"
PRODUCTION_KEYS = {
    "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY", "SITE_URL",
}


class CheckFailed(Exception):
    pass


def command(*args, cwd=ROOT, timeout=45, env=None):
    # CLI output may include environment values or credentials, even on error.
    try:
        return subprocess.run(
            args, cwd=cwd, check=True, text=True, timeout=timeout,
            env=env if env is not None else {k: v for k, v in os.environ.items() if k != "TAVA_DB_URL"},
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        raise CheckFailed(f"{' '.join(args[:2])} failed. Check installation and access.") from None


def github(endpoint):
    return json.loads(command("gh", "api", f"repos/{REPO}/{endpoint}"))


def check_main():
    if (command("git", "branch", "--show-current") != "main"
            or command("git", "status", "--porcelain", "--untracked-files=normal")):
        raise CheckFailed("Start from a clean checkout of main.")
    sha = command("git", "rev-parse", "HEAD")
    branch = github("branches/main")
    if branch.get("protected") is not True or branch["commit"]["sha"] != sha:
        raise CheckFailed("HEAD must match the tip of protected main.")
    for workflow, trigger in (("ci.yml", "push"), ("remote-security.yml", "push"), ("advisors.yml", "schedule")):
        runs = github(f"actions/workflows/{workflow}/runs?branch=main&head_sha={sha}")["workflow_runs"]
        matching = [
            run for run in runs
            if run["head_sha"] == sha and run["head_branch"] == "main"
            and run["event"] in (trigger, "workflow_dispatch")
        ]
        if not matching:
            raise CheckFailed(f"No {workflow} run on main for {sha}.")
        latest = max(matching, key=lambda run: run["run_number"])
        if latest["status"] != "completed" or latest["conclusion"] != "success":
            raise CheckFailed(f"{workflow} has not passed on main for {sha}.")
    print(f"CI, Remote security checks and Advisor watch passed on protected main at {sha}.")
    return sha


def check_alias(project_id, deployment_id=None):
    current = json.loads(command("vercel", "api", f"/v13/deployments/{SITE_HOST}", "--raw", cwd=ROOT / "web"))
    if (current["projectId"] != project_id or current["target"] != "production"
            or current["readyState"] != "READY" or not current["id"]
            or deployment_id is not None and current["id"] != deployment_id):
        raise CheckFailed(f"{SITE_HOST} must resolve to the expected ready production deployment.")
    return current["id"]


def check_vercel():
    web = ROOT / "web"
    binding = web / ".vercel/project.json"
    if not binding.is_file():
        raise CheckFailed("Missing web/.vercel/project.json. Link web/ to tava-dashboard.")
    linked = json.loads(binding.read_text())
    project = json.loads(command("vercel", "project", "inspect", "--format", "json", cwd=web))
    if (not linked.get("projectId") or project["id"] != linked["projectId"]
            or project["name"] != "tava-dashboard" or project.get("rootDirectory") not in (None, "", ".")):
        raise CheckFailed("The web/ binding must resolve to tava-dashboard.")
    check_alias(project["id"])
    records = json.loads(command("vercel", "env", "ls", "production", "--format", "json", cwd=web))
    keys = {
        env["key"] for env in records["envs"]
        if env["target"] == "production" or isinstance(env["target"], list) and "production" in env["target"]
    }
    if missing := PRODUCTION_KEYS - keys:
        raise CheckFailed("Missing Vercel production names " + ", ".join(sorted(missing)))
    print("Verified tava-dashboard binding, production alias and variable names.")
    return project["id"]


def get(path):
    # A redirect or a Set-Cookie must never affect the next anonymous request.
    conn = HTTPSConnection(SITE_HOST, timeout=15)
    try:
        conn.request("GET", path)
        with conn.getresponse() as response:
            return response.status, response.headers
    finally:
        conn.close()


def check_smoke():
    status, headers = get("/login")
    if status != 200 or get("/privacy")[0] != 200:
        raise CheckFailed("/login and /privacy must both return 200.")
    status, root = get("/")
    site = f"https://{SITE_HOST}"
    if status not in {301, 302, 303, 307, 308} or urljoin(site, root.get("Location", "")) != site + "/login":
        raise CheckFailed("Anonymous / must redirect to /login on the production origin.")
    expected = {
        "X-Frame-Options": "deny",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Referrer-Policy": "strict-origin-when-cross-origin",
    }
    for key, value in expected.items():
        if headers.get(key, "").lower() != value:
            raise CheckFailed(f"Invalid or missing {key} on /login.")
    if not re.match(r"max-age=[1-9][0-9]*(?:;|$)", headers.get("Strict-Transport-Security", ""), re.I):
        raise CheckFailed("Invalid or missing Strict-Transport-Security on /login.")
    if not headers.get("Permissions-Policy"):
        raise CheckFailed("Missing Permissions-Policy on /login.")
    csp = headers.get("Content-Security-Policy", "")
    sources = {}
    for directive in csp.split(";"):
        if parts := directive.split():
            sources.setdefault(parts[0].lower(), set(parts[1:]))
    origin = f"https://{SUPABASE_HOST}"
    images = sources.get("img-src", set())
    if ("*" in csp or sources.get("connect-src") != {"'self'", origin, f"wss://{SUPABASE_HOST}"}
            or not {"'self'", origin} <= images <= {"'self'", "data:", "blob:", origin}):
        raise CheckFailed("Expected exact production Supabase origins in the /login CSP.")
    print("Anonymous production routes and /login security headers passed.")


def mobile_versions(ref=None):
    def read(path):
        return command("git", "show", f"{ref}:{path}") if ref else (ROOT / path).read_text()

    def field(source, key, separator, pattern):
        matches = re.findall(rf'^[ \t]*{key}[ \t]*{separator}[ \t]*("?)({pattern})\1[ \t]*$', source, re.M)
        if len(matches) != 1:
            raise CheckFailed(f"Expected one numeric {key}.")
        return matches[0][1]

    android = read("Android/app/build.gradle.kts")
    ios = read("iOS/project.yml")
    numeric_version = r"[0-9]+\.[0-9]+\.[0-9]+"
    version = field(android, "versionName", "=", numeric_version)
    if field(ios, "CFBundleShortVersionString", ":", numeric_version) != version:
        raise CheckFailed("Android and iOS marketing versions differ.")
    android_build = int(field(android, "versionCode", "=", "[0-9]+"))
    ios_build = int(field(ios, "CFBundleVersion", ":", "[0-9]+"))
    return version, android_build, ios_build


def check_mobile(version, base):
    current, android, ios = mobile_versions()
    if version is not None and version != current:
        raise CheckFailed("Marketing versions must equal the supplied MAJOR.MINOR.PATCH.")
    if base is not None:
        previous = command("git", "rev-parse", "--verify", "--end-of-options", base + "^{commit}")
        _, old_android, old_ios = mobile_versions(previous)
        if (android, ios) != (old_android + 1, old_ios + 1):
            raise CheckFailed("Increment each platform's build number by one from the base.")
    print(f"Version {current}, Android build {android}, iOS build {ios}.")
    return current, android, ios


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="check", required=True)
    sub.add_parser("main", help="verify clean protected main and successful GitHub workflows")
    sub.add_parser("web", help="run main and check Vercel binding and production variable names")
    sub.add_parser("smoke", help="check anonymous production routes and security headers")
    mobile = sub.add_parser("mobile", help="check marketing versions and report build numbers offline")
    mobile.add_argument("--version", help="require this exact MAJOR.MINOR.PATCH")
    mobile.add_argument("--base", help="expect both build numbers to increment by one from this Git ref")
    args = parser.parse_args(argv)
    try:
        if args.check in ("main", "web"):
            check_main()
            if args.check == "web":
                check_vercel()
        elif args.check == "smoke":
            check_smoke()
        else:
            check_mobile(args.version, args.base)
    except CheckFailed as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, HTTPException, ValueError, KeyError, AttributeError, TypeError):
        print(f"{args.check} check failed to read the expected data.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
