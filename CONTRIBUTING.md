# Run TAVA locally

Use a disposable Supabase project with invented records. From the repository
root, with Docker and the Supabase CLI installed, run `supabase start`.
To rebuild the **local** database from the migrations and seed, run
`supabase db reset --local`. This erases the local database.

Use the local API URL and public client key in each client. Keep the files
below private. The web server also needs a local service key for invitations
and storage cleanup.

## Web

```sh
umask 077
cp -n web/.env.local.example web/.env.local
git config core.hooksPath .githooks
```

Fill in `web/.env.local`, then run `cd web && bun install --frozen-lockfile && bun run dev`.
Open [the local sign-in page](http://localhost:3000/login). The demo works
without a centre account.

## On a device

- **iOS** Copy [the example](iOS/Config.xcconfig.example) to `iOS/Config.xcconfig`.
  Escape the URL as `https:/$()/example.supabase.co` because xcconfig starts a
  comment at `//`. Run `cd iOS && xcodegen generate` and open the project in Xcode.
- **Android** Use JDK 17 and the Android SDK. Copy [the example](Android/secrets.properties.example)
  to `Android/secrets.properties`. Put a development Firebase configuration in
  `Android/app/google-services.json`. Run `cd Android && ./gradlew installDebug`.
- **Linux** See [station setup](station/README.md).

[CI](.github/workflows/ci.yml) contains the build and test commands, including
the disposable Android configuration for local tests. [Centre decisions](HUMANS.md)
tracks release approvals and hardware checks.
