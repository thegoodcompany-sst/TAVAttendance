#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../web"

if ! bun audit --audit-level=high; then
  echo 'Web audit failed. Check the advisory output above. If an override pins the affected package, update or remove that override in web/package.json, regenerate web/bun.lock with bun install, and rerun this audit.' >&2
  exit 1
fi
