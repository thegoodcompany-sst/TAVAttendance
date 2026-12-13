# Run TAVA locally

## Try the web app

With Bun and Node.js installed, start at the root of a fresh checkout.
The demo works with the sample settings and needs no Supabase server.

```sh
umask 077
git config core.hooksPath .githooks
cd web
test -e .env.local || cp .env.local.example .env.local
bun install --frozen-lockfile
bun run dev
```

Open [the local sign-in page](http://localhost:3000/login) and select
**Try the demo**. Use invented records throughout development.

## Test accounts and sync

Connect all devices to the same disposable Supabase project. To run one
locally, start Docker and run `supabase start` with the Supabase CLI at the
repository root. The [seed](supabase/seed.sql) gives test accounts random
passwords. Set a local password in Supabase Studio to sign in.

In `web/.env.local`, set `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_ANON_KEY` to the API URL and public client key.
Restart the dev server. Invitations and storage cleanup also need
`SUPABASE_SERVICE_ROLE_KEY` on the server. Never put it in a client.

Add database changes as new numbered [migrations](supabase/migrations/).
To replay them on a disposable database, run `supabase db reset --local`
from the repository root. **This replaces all local data with the seed.**

## On a device

Use a development URL the device can reach and the project’s public key.
Keep populated configuration files out of Git.

- **iOS.** On a Mac, copy [the example](iOS/Config.xcconfig.example) to
  `iOS/Config.xcconfig`. Write the URL as `https:/$()/example.supabase.co`
  because `//` starts a comment. Open `iOS/TAVAttendance.xcodeproj` in Xcode.
  If you edit `iOS/project.yml`, run `cd iOS && xcodegen generate`.
- **Android.** Use JDK 17 and Android SDK 37.1. Copy
  [the example](Android/secrets.properties.example) to `Android/secrets.properties`.
  Put the development Firebase configuration in `Android/app/google-services.json`.
  Run `cd Android && ./gradlew installDebug` with a device connected.
- **Linux.** See the [NFC station instructions](station/README.md).

## Before opening a pull request

For web changes, run `bun run test`, `bun run lint` and `bun run build` in
`web/`. Keep the mobile source directories alongside it. Some web tests
check all three apps. [CI](.github/workflows/ci.yml) lists the other checks
and the disposable Android test settings.

For product changes, add a bullet under [Unreleased](RELEASE_NOTES.md#unreleased).
Follow the [project instructions](AGENTS.md). Production changes, releases
and feature switches each require [approval](HUMANS.md).
