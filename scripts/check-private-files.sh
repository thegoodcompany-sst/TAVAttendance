#!/usr/bin/env bash
set -euo pipefail
shopt -s nocasematch

reject_private_file() {
  echo 'Remove signing material or private configuration from the Git index.' >&2
  exit 1
}

# Binary keys and provisioning profiles may contain no scannable text.
git ls-files --cached -z | while IFS= read -r -d '' path; do
  case "${path##*/}" in
    *.example|*.sample|*.template) ;;
    .env|.env.*|.dev.vars|.dev.vars.*) reject_private_file ;;
  esac
  case "$path" in
    *.jks|*.keystore|*.p8|*.p12|*.pfx|*.mobileprovision|*.provisionprofile|*.key|*.keychain|*.keychain-db|*.pem|\
    iOS/Config.xcconfig|Android/secrets.properties|Android/*google-services.json|Android/*/SupabaseConfig.kt|\
    station/config.toml) reject_private_file ;;
  esac
done
