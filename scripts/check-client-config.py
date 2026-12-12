#!/usr/bin/env python3
"""Check the Supabase key shape in a native release input without contacting Supabase."""

import argparse
import os
from pathlib import Path
import plistlib
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "station"))
from tava_station.config import is_public_key


KEY = "SUPABASE_ANON_KEY"


def read_key(path, android):
    try:
        text = path.read_text(encoding="latin-1" if android else "utf-8-sig")
    except FileNotFoundError:
        if not android:
            raise
        text = ""

    # Support the examples' plain assignments. Reject syntax that could hide
    # another value from us (includes, conditional settings, escaped names).
    key = None
    for line in text.split("\n"):
        if android:
            line = line.lstrip(" \t\f")
            if line.startswith(("#", "!")):
                continue
        else:
            line = line.partition("//")[0].strip()
        if not line:
            continue
        name, separator, value = line.partition("=")
        name = name.rstrip(" \t\f")
        if not separator or not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or line.endswith("\\"):
            raise ValueError
        if name == KEY:
            if key is not None:
                raise ValueError
            key = value.lstrip(" \t\f")
    if android and key is None:
        return os.environ.get(KEY)
    return key


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--android", type=Path, help="secrets.properties (falls back to the environment)")
    source.add_argument("--ios", type=Path, help="Config.xcconfig")
    source.add_argument("--plist", type=Path, help="built iOS app's Info.plist")
    args, extra = parser.parse_known_args()
    if extra:
        parser.error("Supply one configuration path only.")
    try:
        if args.plist:
            info = plistlib.loads(args.plist.read_bytes())
            key = info.get(KEY) if isinstance(info, dict) else None
        else:
            key = read_key(args.android or args.ios, args.android is not None)
    # Even plist encoding and date errors can include untrusted file content.
    except Exception:
        sys.exit("Cannot read native release configuration. Use plain NAME=value settings or the app plist.")
    if not is_public_key(key):
        sys.exit(f"{KEY} must be a Supabase publishable key or legacy anon JWT.")
    print("Native Supabase key has a public client format.")


if __name__ == "__main__":
    main()
