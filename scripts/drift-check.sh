#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
scripts/prod-psql.py -qAt -f scripts/schema-references.sql > "$tmp"
unset TAVA_DB_URL
node scripts/check-web-schema.mjs "$tmp"
