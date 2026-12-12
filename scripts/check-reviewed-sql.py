"""Offline provenance for forward migrations. Run at the repository root with pglast==7.25.

The manifest covers ordered replay. Verification rejects standalone backfills
with later changes to the same function or view. Neither mode authorizes an apply.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from pglast import ast, parse_sql, parser
from pglast.enums import ObjectType


MIGRATIONS = Path("supabase/migrations")
NAME = re.compile(r"[0-9]{3}_[a-z0-9][a-z0-9_]*\.sql")
FUNCTIONS = (ObjectType.OBJECT_FUNCTION, ObjectType.OBJECT_ROUTINE)


def git(*args):
    return subprocess.check_output(
        ["git", "--no-replace-objects", *args], stderr=subprocess.DEVNULL,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
    )


def forward_blobs(commit):
    if git("rev-parse", "--show-prefix").strip():
        sys.exit("Run at the repository root.")
    if not re.fullmatch(r"[0-9a-f]{40}", commit) or git("rev-parse", "HEAD").decode().strip() != commit:
        sys.exit("Check out the full reviewed commit SHA.")
    if MIGRATIONS.parent.is_symlink() or MIGRATIONS.is_symlink():
        sys.exit("Refusing a symlink in the migration directory path.")
    blobs = {}
    numbers = set()
    for record in git("ls-tree", "-z", f"{commit}:{MIGRATIONS}").decode().split("\0"):
        if not record:
            continue
        header, name = record.split("\t", 1)
        if not name.lower().endswith(".sql"):
            continue
        mode, kind, oid = header.split()
        if not NAME.fullmatch(name) or mode not in ("100644", "100755") or kind != "blob":
            sys.exit("Expected regular committed forward files named NNN_name.sql.")
        if name[:3] in numbers:
            sys.exit(f"Ambiguous migration number {name[:3]}.")
        numbers.add(name[:3])
        blobs[name] = oid
    files = {p.name for p in MIGRATIONS.iterdir() if p.name.lower().endswith(".sql")}
    if not blobs or files != blobs.keys():
        sys.exit("Forward migration set differs from the reviewed commit or is empty.")
    for name, oid in sorted(blobs.items()):
        path = MIGRATIONS / name
        if path.is_symlink() or not path.is_file():
            sys.exit(f"{name} must be a regular file.")
        data = git("cat-file", "blob", oid)
        if path.read_bytes() != data:
            sys.exit(f"{name} differs from its reviewed Git blob.")
        yield name, data


def object_key(kind, parts):
    # Treat overloads and signature changes conservatively as the same RPC.
    names = tuple(part.sval for part in parts)
    return (kind, "public", *names) if len(names) == 1 else (kind, *names)


def changes(data):
    for raw in parse_sql(data.decode("utf-8")):
        match raw.stmt:
            case ast.CreateFunctionStmt(funcname=name, is_procedure=False):
                yield object_key("function", name)
            case ast.AlterFunctionStmt(objtype=kind, func=func) if kind in FUNCTIONS:
                yield object_key("function", func.objname)
            case ast.ViewStmt(view=view) | ast.AlterTableStmt(objtype=ObjectType.OBJECT_VIEW, relation=view):
                yield "view", view.schemaname or "public", view.relname
            case ast.DropStmt(removeType=kind, objects=objects) if kind in FUNCTIONS:
                for obj in objects:
                    yield object_key("function", obj.objname)
            case ast.DropStmt(removeType=ObjectType.OBJECT_VIEW, objects=objects):
                for obj in objects:
                    yield object_key("view", obj)


def manifest(commit):
    files = {}
    touched = {}
    for name, data in forward_blobs(commit):
        files[name] = {"sha256": hashlib.sha256(data).hexdigest(), "later_changes": []}
        current = set(changes(data))
        # 061 conditionally replaces the station predicate inside dynamic SQL.
        if name == "061_fail_closed_role_checks.sql":
            current.add(("function", "public", "is_arrival_station"))
        for earlier, objects in touched.items():
            if objects & current:
                files[earlier]["later_changes"].append(name)
        touched[name] = current
    return files


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    modes = cli.add_subparsers(dest="mode", required=True)
    modes.add_parser("manifest").add_argument("commit")
    verify = modes.add_parser("verify")
    verify.add_argument("commit")
    verify.add_argument("filename", help="exact forward basename, NNN_name.sql")
    verify.add_argument("sha256", help="digest from the independent review")
    args = cli.parse_args()
    files = manifest(args.commit)
    if args.mode == "manifest":
        print(json.dumps({"commit": args.commit, "files": files}, indent=2))
        return
    entry = files.get(args.filename)
    if not entry:
        sys.exit("Expected an exact committed forward migration basename.")
    if args.sha256 != entry["sha256"]:
        sys.exit("SHA-256 differs from review.")
    risks = []
    if args.filename == "059_nfc_arrival_station.sql":
        risks.append("A delayed 059 requires both 061 and 063 in order.")
    if entry["later_changes"]:
        risks.append("Later changes in " + ", ".join(entry["later_changes"]))
    if risks:
        sys.exit("Refusing standalone verification. " + " ".join(risks))
    print(f"Verified {args.filename} at {args.commit} SHA-256 {args.sha256}. Offline check only.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, subprocess.CalledProcessError, parser.ParseError):
        sys.exit("Cannot read or parse reviewed migrations. Check the local Git checkout and SQL.")
