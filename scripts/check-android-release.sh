#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../Android"
work=$(realpath "$(mktemp -d)")
trap 'rm -rf -- "$work"' EXIT

# Copy build inputs only. Gradle prefers secrets.properties over the environment,
# and the Google Services plugin can pick up variant-specific configuration.
rsync -rRp --exclude=google-services.json --exclude=secrets.properties \
    --exclude='*.jks' --exclude='*.keystore' --exclude='*.p12' \
    gradlew gradle gradle.properties build.gradle.kts settings.gradle.kts \
    app/build.gradle.kts app/proguard-rules.pro app/src "$work/"
cd "$work"
cat > app/google-services.json <<'EOF'
{
  "project_info": {"project_number": "000000000000", "project_id": "ci-placeholder"},
  "client": [{
    "client_info": {
      "mobilesdk_app_id": "1:000000000000:android:0000000000000000",
      "android_client_info": {"package_name": "com.example.tavattendance"}
    },
    "api_key": [{"current_key": "ci-placeholder"}]
  }],
  "configuration_version": "1"
}
EOF

export SUPABASE_PROJECT_URL=https://example.invalid
export SUPABASE_ANON_KEY=ci-placeholder-anon-key
export KEYSTORE_FILE="$PWD/smoke.p12" KEY_ALIAS=smoke
export KEYSTORE_PASSWORD=ci-placeholder KEY_PASSWORD=ci-placeholder
keytool -genkeypair -noprompt -keystore "$KEYSTORE_FILE" -storetype PKCS12 \
    -storepass:env KEYSTORE_PASSWORD -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 \
    -validity 1 -dname 'CN=Disposable CI build'

./gradlew :app:assembleRelease --no-daemon --console=plain 2>&1 |
    awk '/^> Task :app:[[:alnum:]]+ FAILED$/ {print}' || {
        status=$?
        echo "Android release build failed (exit $status)." >&2
        exit "$status"
    }
for output in apk/release/app-release.apk mapping/release/mapping.txt; do
    if [[ ! -s app/build/outputs/$output ]]; then
        echo "Missing or empty Android release output: $output" >&2
        exit 1
    fi
done
echo "Android release APK and R8 mapping verified."
