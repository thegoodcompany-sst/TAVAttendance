#!/usr/bin/env python3
"""Run a production gate without putting the pooler URI in argv or diagnostics."""

import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import parse_qsl, unquote, urlsplit


def connection_env(uri):
    # PGDATABASE is a database name. libpq won't expand a URI passed through it.
    if re.search(r"\s|%(?![0-9A-Fa-f]{2})", uri):
        raise ValueError
    url = urlsplit(uri)
    if url.scheme not in ("postgres", "postgresql") or url.fragment:
        raise ValueError
    if not (url.username and url.password and url.hostname and url.path[1:]):
        raise ValueError
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("PGSERVICE", "PGHOSTADDR", "SUPABASE_", "TAVA_DB_URL"))}
    env.update({
        "PGHOST": url.hostname,
        "PGPORT": str(url.port if url.port is not None else 5432),
        "PGUSER": unquote(url.username, errors="strict"),
        "PGPASSWORD": unquote(url.password, errors="strict"),
        "PGDATABASE": unquote(url.path[1:], errors="strict"),
    })
    options = {"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT",
               "connect_timeout": "PGCONNECT_TIMEOUT", "application_name": "PGAPPNAME"}
    for key, value in parse_qsl(url.query, strict_parsing=True, errors="strict"):
        if key not in options or not value:
            raise ValueError
        env[options.pop(key)] = value
    return env


def main():
    args = sys.argv[1:]
    if args not in (["-qAt", "-f", "scripts/schema-references.sql"],
                    ["-f", "scripts/prod-security-check.sql"]):
        sys.exit("Expected a read-only schema or production security check.")
    try:
        env = connection_env(os.environ.get("TAVA_DB_URL", ""))
        env["PGOPTIONS"] = "-c default_transaction_read_only=on"
        result = subprocess.run(
            ["psql", "-X", "-w", "-v", "ON_ERROR_STOP=1", *args],
            cwd=Path(__file__).resolve().parents[1], env=env, stdin=subprocess.DEVNULL, capture_output=True,
        )
    except ValueError:
        sys.exit("Set TAVA_DB_URL to a valid Postgres session pooler URI.")
    except OSError:
        sys.exit("Could not launch psql for the production check.")
    if result.returncode:
        # A malformed connection or server error can contain credential material.
        line = re.search(rb"prod-security-check\.sql:(\d+):", result.stderr)
        where = f" at prod-security-check.sql line {int(line[1])}" if line else ""
        sys.exit(f"Production psql check failed{where} (exit {result.returncode}).")
    sys.stdout.buffer.write(result.stdout)


if __name__ == "__main__":
    main()
