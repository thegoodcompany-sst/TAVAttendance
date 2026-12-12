"""Publish a reviewed revision with python3 -m scripts.deploy_web <full SHA>."""

import argparse
import json
import os
from pathlib import Path
import re
import sys
import tarfile
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit

from scripts import preflight


def check_database():
    uri = os.environ.get("TAVA_DB_URL", "")
    db = urlsplit(uri)
    ref = preflight.SUPABASE_HOST.split(".")[0]
    host = db.hostname or ""
    pooled = host.endswith(".pooler.supabase.com") and unquote(db.username or "").endswith("." + ref)
    if not pooled and host != "db." + preflight.SUPABASE_HOST:
        raise preflight.CheckFailed("TAVA_DB_URL must target the dashboard's Supabase project.")
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TAVA_DB_URL")}
    preflight.command("scripts/drift-check.sh", env=env)
    preflight.command("scripts/prod-psql.py", "-f", "scripts/prod-security-check.sql", env=env)


def verify_web(directory):
    env = {
        "HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "NEXT_TELEMETRY_DISABLED": "1",
        "NEXT_PUBLIC_SUPABASE_URL": "https://example.supabase.co",
        "NEXT_PUBLIC_SUPABASE_ANON_KEY": "ci-placeholder-anon-key",
    }
    for args in (("install", "--frozen-lockfile"), ("audit", "--audit-level=high"),
                 ("run", "test"), ("run", "lint"), ("run", "build")):
        print("Running bun", *args, flush=True)
        preflight.command("bun", *args, cwd=directory, timeout=900, env=env)


def deploy(sha):
    if not re.fullmatch("[a-f0-9]{40}", sha) or preflight.check_main() != sha:
        raise preflight.CheckFailed("Provide the full SHA of the reviewed protected main commit.")
    project = preflight.check_vercel()
    check_database()
    with TemporaryDirectory() as temp:
        archive = Path(temp) / "source.tar"
        # Vitest checks native Study Space filters too. Only tracked web files get published.
        preflight.command("git", "archive", "--format=tar", f"--output={archive}",
                          sha, "web", "Android/app/src", "iOS/TAVAttendance")
        source = Path(temp) / "web"
        with tarfile.open(archive) as files:
            verify = Path(temp) / "verify"
            files.extractall(verify, filter="data")
            verify_web(verify / "web")
            files.extractall(temp, members=[m for m in files if m.name.startswith("web/")], filter="data")

        if preflight.check_main() != sha or preflight.check_vercel() != project:
            raise preflight.CheckFailed("The commit or project changed during verification.")
        check_database()
        result = json.loads(preflight.command(
            "vercel", "deploy", "--prod", "--yes", "--project", project, "--format", "json",
            "--meta", f"sourceCommit={sha}", cwd=source, timeout=1800,
        ))
    deployed = result.get("deployment", result)
    if (deployed["readyState"] != "READY" or deployed["target"] != "production"
            or not re.fullmatch(r"https://[a-zA-Z0-9-]+\.vercel\.app", deployed["url"])
            or not deployed["id"]):
        raise preflight.CheckFailed("Could not confirm a ready production deployment.")
    print(f"{sha} deployed to {deployed['url']}", flush=True)
    preflight.check_alias(project, deployed["id"])
    preflight.check_smoke()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha")
    args = parser.parse_args()
    try:
        deploy(args.sha)
    except preflight.CheckFailed as error:
        sys.exit(str(error))
    except (OSError, preflight.HTTPException, ValueError, KeyError, AttributeError, TypeError, tarfile.TarError):
        sys.exit("Unable to verify the deployment. Check the project before retrying.")


if __name__ == "__main__":
    main()
