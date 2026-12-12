"""Compare native and web keys with a clean local replay of feature_flags."""

from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]


def client_keys(root):
    ios = (root / "iOS/TAVAttendance/Services/FeatureFlags.swift").read_text()
    android = (root / "Android/app/src/main/java/com/example/tavattendance/data/service/FeatureFlags.kt").read_text()
    web = (root / "web/lib/feature-flags.ts").read_text()
    keys = web.split("const featureFlagKeys = [", 1)[-1].split("] as const", 1)[0]
    return {
        "iOS": re.findall(r'^\s*case\s+\w+\s*=\s*"(\w+)"', ios, re.M),
        "Android": re.findall(r'^\s*const val\s+\w+\s*=\s*"(\w+)"', android, re.M),
        "web": re.findall(r"""['"](\w+)['"]""", keys),
    }


def issues(rows, clients):
    flags = {}
    for row in rows:
        match = re.fullmatch(r"([a-z][a-z0-9_]*)\|([tf])", row.strip())
        if not match:
            yield "Expected unaligned psql rows of key|enabled from a local reset."
            return
        key, enabled = match.groups()
        if key in flags:
            yield f"Duplicate database key {key}"
        if enabled == "t" and key != "test_mode":  # Existing exception in 020.
            yield f"{key} must ship disabled."
        flags[key] = enabled
    if not flags:
        yield "No flags returned by the local database."
        return
    for client, keys in clients.items():
        if len(keys) != len(set(keys)):
            yield f"Duplicate {client} flag keys."
        expected = set(flags)
        if client != "web":
            expected -= {"awards", "nfc_sign_in"}
        if missing := expected - set(keys):
            yield f"Missing {client} flags: {', '.join(sorted(missing))}"
        if unknown := set(keys) - set(flags):
            yield f"Unknown {client} flags: {', '.join(sorted(unknown))}"


if __name__ == "__main__":
    errors = list(issues(sys.stdin, client_keys(ROOT)))
    if errors:
        sys.exit("\n".join(errors))
    print("Feature flags match the clean replay.")
