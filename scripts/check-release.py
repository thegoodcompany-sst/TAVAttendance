#!/usr/bin/env python3
"""Inspect pending mobile changes or verify a committed release without network access."""

import argparse
from datetime import date
import plistlib
import re
import subprocess
import sys
from xml.parsers.expat import ExpatError

from preflight import CheckFailed, ROOT, check_mobile, command, mobile_versions


LEDGER = "RELEASE_NOTES.md"
ANDROID_NOTES = "Android/release-notes.txt"
PLIST = "iOS/TAVAttendance/Info.plist"
PROJECT = "iOS/TAVAttendance.xcodeproj/project.pbxproj"
INPUTS = (LEDGER, ANDROID_NOTES, PLIST, PROJECT, "Android/app/build.gradle.kts", "iOS/project.yml")
HEADING = re.compile(r"^##[ \t]+(.+?)[ \t]*\r?$", re.MULTILINE)


def git_bytes(*args):
    # Status columns and historical release notes both need exact whitespace.
    return subprocess.check_output(["git", *args], cwd=ROOT, stderr=subprocess.DEVNULL, timeout=45)


def ledger(text):
    headings = list(HEADING.finditer(text))
    if not headings or headings[0][1] != "Unreleased" or any(h[1] == "Unreleased" for h in headings[1:]):
        raise CheckFailed("Expected a single leading Unreleased section in RELEASE_NOTES.md.")
    end = headings[1].start() if len(headings) > 1 else len(text)
    return text[headings[0].end():end].strip(), text[end:]


def inventory(label, paths):
    # Sample across components without printing arbitrary data filenames.
    sample = {}
    for path in paths:
        if path in INPUTS or re.fullmatch(
            r"[A-Za-z0-9_][A-Za-z0-9_()\[\]/.+-]*\.(?:kt|kts|swift|py|ts|tsx|mjs|css|sql|sh|md)", path
        ):
            sample.setdefault(path.split("/")[0] if "/" in path else ".", path)
    print(f"{label} ({len(paths)})", *list(sample.values())[:6])


def intake():
    check_mobile(None, None)
    # --grep also matches body lines, so check the actual subject.
    releases = command("git", "log", "--grep=^release:", "--format=%H %s")
    base = next((line.split()[0] for line in releases.splitlines()
                 if re.match(r"^[0-9a-f]+ release:", line)), None)
    if not base:
        raise CheckFailed("No release: commit in local history. Check checkout depth.")
    pending, _ = ledger((ROOT / LEDGER).read_text())
    bullets = len(re.findall(r"^[-*] ", pending, re.MULTILINE))
    print(f"Last release {base}. HEAD {command('git', 'rev-parse', 'HEAD')}.")
    print(f"Unreleased bullets ({bullets}), lines ({len(pending.splitlines())}).")
    print(f"Commits since release ({command('git', 'rev-list', '--count', base + '..HEAD')}).")
    changed = git_bytes("diff", "--no-renames", "--name-only", "-z", base, "HEAD").decode(errors="replace")
    inventory("Committed files", changed.split("\0")[:-1])
    status = git_bytes("--no-optional-locks", "status", "--porcelain=v1", "-z",
                       "--no-renames", "--untracked-files=all").decode(errors="replace").split("\0")[:-1]
    inventory("Pending tracked files", [p[3:] for p in status if not p.startswith("??")])
    inventory("Untracked files", [p[3:] for p in status if p.startswith("??")])


def blob(ref, path):
    return git_bytes("cat-file", "blob", f"{ref}:{path}")


def changes(base):
    base = command("git", "rev-parse", "--verify", "--end-of-options", base + "^{commit}")
    previous, history = ledger(blob(base, LEDGER).decode())
    current, released = ledger((ROOT / LEDGER).read_text())
    if not current and released.endswith(history) and released != history:
        check_notes(base, "HEAD", released.split()[1])
        return
    paths = git_bytes("diff", "--no-renames", "--name-only", "-z", base, "--").decode().split("\0")
    entrypoints = {"web/proxy.ts", "web/next.config.ts", "web/instrumentation-client.ts", "web/vercel.json"}
    product = ("web/app/", "web/components/", "web/lib/", "web/public/", "iOS/TAVAttendance/",
               "Android/app/src/main/", "station/tava_station/", "supabase/migrations/", "supabase/functions/")
    for path in paths:
        if path not in entrypoints and not path.startswith(product):
            continue
        if re.search(r"[._]test\.|\.(?:spec|d)\.tsx?$|/(?:tests?|__tests__)/|\.md$", path):
            continue
        if current == previous or not re.search(r"^[-*] \S", current, re.MULTILINE):
            raise CheckFailed("Record product changes under Unreleased in RELEASE_NOTES.md.")
        break


def check_notes(base, head, version):
    _, history = ledger(blob(base, LEDGER).decode())
    pending, released = ledger(blob(head, LEDGER).decode())
    if pending:
        raise CheckFailed("Leave Unreleased empty.")
    heading = HEADING.match(released)
    match = heading and re.fullmatch(re.escape(version) + r" — ([0-9]{4}-[0-9]{2}-[0-9]{2})", heading[1])
    if not match:
        raise CheckFailed("Expected ## VERSION — YYYY-MM-DD immediately after Unreleased.")
    try:
        date.fromisoformat(match[1])
    except ValueError:
        raise CheckFailed("Invalid release date.") from None
    next_heading = HEADING.search(released, heading.end())
    end = next_heading.start() if next_heading else len(released)
    if not released[heading.end():end].strip():
        raise CheckFailed("The new release section is empty.")
    if released[end:] != history or re.search(r"^##\s+" + re.escape(version) + r"\s", history, re.M):
        raise CheckFailed("Preserve earlier releases and add the requested version only once.")
    notes = blob(head, ANDROID_NOTES)
    if not notes.strip() or notes.strip() == blob(base, ANDROID_NOTES).strip():
        raise CheckFailed("Update Android/release-notes.txt with nonempty release notes.")
    current, code, _ = mobile_versions(head)
    if current != version or not notes.splitlines()[0].endswith(f"v{current} (build {code})".encode()):
        raise CheckFailed("Android/release-notes.txt must identify the current version and build on its first line.")


def check_project(head, version, build):
    info = plistlib.loads(blob(head, PLIST))
    if (not isinstance(info, dict) or info.get("CFBundleShortVersionString") != version
            or str(info.get("CFBundleVersion")) != str(build)):
        raise CheckFailed("Regenerate the app Info.plist from iOS/project.yml with XcodeGen.")
    project = blob(head, PROJECT).decode()
    configs = re.findall(r'buildSettings\s*=\s*\{([^{}]*)\};\s*name\s*=\s*"?([A-Za-z]+)"?;', project)
    app = {name: settings for settings, name in configs
           if re.search(r'\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?com\.tava\.TAVAttendance"?;', settings)}
    for config in ("Debug", "Release"):
        if not re.search(r'\bINFOPLIST_FILE\s*=\s*"?TAVAttendance/Info\.plist"?;', app.get(config, "")):
            raise CheckFailed(f"The generated {config} app configuration must use TAVAttendance/Info.plist.")


def verify(version, ref):
    base = command("git", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
    head = command("git", "rev-parse", "HEAD")
    if base == head or command("git", "merge-base", base, head) != base:
        raise CheckFailed("The supplied base must precede HEAD.")
    if command("git", "--no-optional-locks", "status", "--porcelain", "--", *INPUTS):
        raise CheckFailed("Commit all release inputs before verifying HEAD.")
    if not command("git", "log", "-1", "--format=%s", head).startswith("release:"):
        raise CheckFailed("Start the release commit subject with 'release:' so intake can find it.")
    _, _, build = check_mobile(version, base)
    check_notes(base, head, version)
    check_project(head, version, build)
    print(f"Verified local mobile release {head} against {base}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    sub.add_parser("intake", help="summarize local changes since the last release commit")
    changed = sub.add_parser("changes", help="check for pending notes with product changes")
    changed.add_argument("--base", required=True, help="comparison commit")
    snapshot = sub.add_parser("verify", help="verify the release committed at HEAD")
    snapshot.add_argument("--version", required=True, help="approved MAJOR.MINOR.PATCH")
    snapshot.add_argument("--base", required=True, help="recorded pre-release Git ref")
    args = parser.parse_args()
    try:
        if args.mode == "intake":
            intake()
        elif args.mode == "changes":
            changes(args.base)
        else:
            verify(args.version, args.base)
    except CheckFailed as error:
        sys.exit(str(error))
    except (OSError, ValueError, ExpatError, plistlib.InvalidFileException, subprocess.SubprocessError):
        sys.exit("Cannot read the expected release files or Git history.")


if __name__ == "__main__":
    main()
