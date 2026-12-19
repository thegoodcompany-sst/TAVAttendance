# Release notes

## Unreleased

### Taking attendance

- Web registers and the sign-in board warn staff about competing edits.
  Long registers load in batches, even when staff scroll quickly.
- A kiosk tap saves all the student’s classes together. Closed classes stay
  visible with sign-in disabled. Undo a dismissal before clearing a mark
  or marking a student absent.
- Both mobile kiosks load classes and registers together and keep saves in
  progress during a refresh. They still need a connection. Android asks
  staff to confirm changes to **On Time**.
- Editing a past class with session notes switched off preserves the saved
  note. Android loads the note and substitute details when staff open a class.
- The [staff guide](docs/test-kit/STAFF_GUIDE.md) covers corrections and
  offline work. The [pilot checklist](docs/test-kit/PRE_PILOT_CHECKLIST.md)
  uses test accounts to check what happens when two people edit a mark.

### Offline marks and device access

- Tutor phones check the account and the last known time of each mark before
  syncing up to 500 edits at a time. They keep unconfirmed edits and show
  rejected marks even after an interrupted correction or clear.
- Each phone blocks **End Class** while it has unsent marks for that class.
  Signing out asks for confirmation before discarding marks. On iOS, retrying
  an account check keeps offline marks.
- Both apps encrypt kiosk PIN verifiers using iOS Keychain or Android Keystore.
  Upgrades keep the PIN and lockout. PIN checks run off the main thread.
  If the app can’t read the saved credentials, the kiosk stays locked.
- Android requires a fresh device unlock after an account change, an app
  restore or a return from the background. Unlocking restores the previous
  screen. A confirmed sign-out resets an unsupported unlock method.
- On iOS, changing accounts or leaving the app cancels an unfinished unlock.
  The PIN keypad uses system buttons. Saving a PIN relocks the kiosk,
  including in the demo.

### iOS and Android

- iOS uses native sign-in and late-reason forms, kiosk search and a selection
  bar above the keyboard. Long names have room above the attendance buttons.
- The iOS dismissal prompt counts only eligible students. If attendance or
  dismissal fails to save, the affected students stay selected for review.
- iOS reuses enrolment and CSV export data. Class history loads teacher names
  only for substitutes and staff selection.
- Android keeps message and result drafts on screen when it can’t confirm a
  save. Refresh before retrying to avoid duplicates.
- Android blocks duplicate sign-in attempts, saves credentials off the main
  thread and skips writing an unchanged queue when reopening it.

### Website and reports

- Choose **Try the demo** on the sign-in page to use sample records. The
  web and iOS demos reset separately.
- The dashboard, classes, students, reports, messages and result slips now
  share navigation, loading indicators, retry and keyboard controls on desktop
  and mobile. Pages verify the user and load account details in parallel.
- Dashboard totals, class lists and two weeks of history now come from the
  same point in time. Weekly trends and monthly comparisons share one query.
  App health loads daily totals without downloading individual sync events.
- Analytics, exports and school reports now handle database limits on rows
  per request. Exports escape spreadsheet formulas. History keeps archived
  tuition attendance.
- CSV imports require consent confirmation and save up to 100 records per
  request. Staff can edit and retry just the rejected rows.
- Imports, student changes, invitations and result uploads skip a second
  page load. Result uploads can recover after an interrupted save.

### Database and maintenance

- The database checks the account role once per query on busy lists and
  reports. Access to each class, student and subject is still checked.
  Tutor registers check class assignments together and skip substitute
  checks for sessions without a substitute.
- Fresh installations grant access to profiles and grades according to role.
  Only admins can record dismissals. Retrying a dismissal keeps the original
  time and staff member. Dismissal notices, acknowledgements and family
  disclosures omit Study Space.
- Storage cleanup checks that abandoned uploads are gone before removing
  tracking records. Stalled folders can be retried. Empty folders need
  fewer requests.
- The Linux station verifies its account, renews expired sessions and streams
  tap results to the display. NFC remains on hold.
- Updated web dependencies, Android build tools and iPad build checks.
  CI checks access rules, migrations, client boundaries, release inputs,
  database dependencies and simultaneous attendance edits and class closure.
- Browser checks cover keyboard use, import recovery and the compressed
  JavaScript size of seven routes. Queue tests exercise encrypted storage
  even on unsigned iOS simulators.

See [release checks](HUMANS.md#production-decisions-and-release-holds) for
migrations 062–075 and the remaining device tests.

- Database grants: migration 076 revokes `TRUNCATE`, `REFERENCES` and
  `TRIGGER` from `anon` and `authenticated` on every public table and view, and
  removes them from the default privileges for future tables. RLS never applies
  to `TRUNCATE`, so the old Supabase default ACL let either client role wipe a
  whole table past every policy and trigger (review finding SEC-1). The
  production security check now asserts this globally instead of for
  `correction_requests` only.

## 1.1.3 — 2026-08-17

- Uploaded Android build 6 to Firebase App Distribution and iOS build 8 to
  TestFlight. Both used `c2abd6e` before the version bump.
- The centre planned a two-month September pilot for fewer than 50 students.
  Before starting, staff needed to verify that delayed offline edits could
  not overwrite newer corrections. The [roadmap](ROADMAP.md) lists the
  proposals to revisit after the pilot, from class lists to pick-up records
  and family messages. Finance, payroll, sales and general business software
  remained out of scope.
- Removed the dashboard mock and completed tasks, fixed architecture links
  and retired merged or abandoned branches.
- At release time, `EdmundLimBoEn` became the sole `production-security`
  reviewer with self-review allowed. Two inactive reviewers had delayed
  Remote security checks and Advisor watch.
- Fixed the `deno fmt` failure in `cleanup-student-storage` that began on
  2026-08-05.
- All three apps began rejecting NRIC and FIN numbers in staff and parent
  messages as well as notes. [HUMANS.md](HUMANS.md) §73 tracks the database
  trigger and `send_parent_message` changes in migration 057.
- Pinned `brace-expansion` 5.0.9, `nanoid` 3.3.18 and `js-yaml` 4.3.1.
  The previous `nanoid` 3.3.17 was affected by GHSA-2v37-7h3g-55p8.
- Consolidated contributor instructions, kiosk behaviour, testing and
  cross-platform changes into separate guides. Removed migration counts.
  The 2026-08-11 production check confirmed migration 056 was already in place.

### Absences and student history

- Android began saving advance notice with absences at the kiosk, in
  registers, during sync and when editing past sessions. Marking the rest
  of a class absent records no notice. Android could read an optional
  `late_reason` but had no control for entering it.
- **Students** on Android shows 12 months by class and up to 50 recent marks.
  The profile opened from a register covers 30 days. Tutors see a note about
  their access.
- Web registers and the sign-in board let staff record whether a family gave
  notice. Badges, recent records and CSV exports show the distinction.
  Parent views stayed the same.
- The website added the same 12-month class summary as iOS, with an access
  note for tutors on mobile.
- Migration 056, applied on 2026-08-07, added
  `attendance_records.absence_informed`. The iOS kiosk, register, offline
  sync and edits to past sessions use this staff-only field. The report
  categories stayed **Present**, **Late** and **Absent**.
- **Students** on iOS shows each class and recent marks over 12 months.
  Tutors see a note when the list covers only their classes.

### Other changes

- Moved instructions into `AGENTS.md` and linked them from `CLAUDE.md`.
  The August 6 staff review confirmed migration 055 had retired **Excused**,
  unmarked students appeared as **Not Here Yet** and past sessions were
  editable. The team corrected the README and added absence notice and
  student history to the build plan in `NEXT_BUILD_CHANGES.md`.
- Added tests for Study Space exclusions in mobile history, attendance and
  parent summaries, `notify-parent` inputs and `cleanup-student-storage` paths.
  Removed duplicate files that interfered with tests and Android builds.
- Fixed an iOS kiosk crash when a student had several dismissals on one
  day. The card shows the latest dismissal.
- Removed unused web queries, charts, exports and four dependencies. Mobile
  web pages reuse profile and class data within a request. Android CI added lint.
- Removed the AltStore export, duplicate iOS export settings, Android clean
  script and outdated database access plan.
- All apps now use **Not Here Yet** for an empty mark. Clearing a mark
  deletes its record. The database checks who requested the change and
  handles retries without clearing a newer mark.
- Moved **Add Student** to the first tile on the website and removed the
  duplicate header button.
- Restored the hidden **Remove** button on the web **Users** page.
- Added the [pilot checklist](docs/test-kit/PRE_PILOT_CHECKLIST.md) and
  revised the staff guide and 15-minute rehearsal to cover what staff
  needed to check before using real records.
- Updated the web dashboard colours, sidebar, status badges and attendance
  charts. Also revised class and student summaries, student creation, unread
  messages and invitations. The fonts and database schema stayed the same.
- Updated `sync_attendance_test` for migration 054. The test signs in as the
  seed admin, records that account on sync receipts and uses the session
  controls to end test classes.

## 1.1.2 — 2026-07-31

This release fixed Android builds and changed how both mobile apps protect
unsent attendance.

- Fixed Android release builds by repairing calls between the kiosk,
  registers and the service for editing past sessions.
- Switched web installs and checks to Bun and removed the npm lockfile.
  Dependabot groups minor updates and patches monthly, leaves major tooling
  upgrades for manual review and opens security updates immediately.
- Split up the kiosk screens, PIN checks, attendance services, Android
  student profile and web queries. Added tests for lockouts, profile tabs,
  attendance and audit history.
- The July 29 fixes restricted result links to the student’s folder, capped
  imports at 500 rows, hid sign-in and invitation error details, and checked
  IDs and dates in message and audit filters. Migration 054 tightened access
  to Study Space, offline sync, parent links and device tokens. iOS adopted
  constant-time PIN comparison. Android disabled cloud backup of app data.
- Restored Android access to consent status, personal data exports and
  other privacy controls.
- Updated Android Gradle Plugin to 9.3 with built-in Kotlin, Supabase Swift
  to 2.53, Next.js to 16.2.12 and React to 19.2.8. Deferred ESLint 10 and
  TypeScript 7 because of compatibility issues.
- Fixed test data setup around midnight by using Singapore dates for both
  sample classes and session checks.
- Changed **Today** on the web to a compact daily register.

### Accounts and offline attendance

- iOS and Android encrypted pending marks with a separate AES-GCM key for
  each installation. Tests cover migration from plain text and detection
  of modified data. Fixed Android crashes during biometric unlock and when
  dates, documents or sessions were missing.
- Rotated the production App Review admin password and synchronized the new
  credential to App Store Connect without storing it in the repository.
- Fixed Android PIN attempt counting and lockout messages. Added lockout
  tests, web security checks on pull requests and a protected environment
  for workflows that use production secrets.
- Patched Next.js and related packages. Android moved sign-in sessions and
  PKCE verifiers from plain text to AES-GCM storage using Android Keystore.
  Updated the release instructions, staff advice for failed syncs and breach
  plan for preserving evidence and assessing notification requirements.
- Restored superadmin access to feature switches and tested that ordinary
  admins cannot change them. Updated web build dependencies.
- Superadmins can download a ZIP of CSV files from the dashboard. It omits
  Study Space attendance and the contents of private files.
- Fixed permission checks for assignments, substitutes, registers, timestamps,
  past edits, offline sync, parent data, role changes, messages, results,
  corrections and optional features. Pseudonymisation now replaces student
  identifiers. Session history can still identify a student.
- The server checks access and timing for sessions, class lists, notes and
  registers. Closed classes stay closed. Recent substitute history is read-only.
  Mobile profile requests check the account. Only parents and admins can
  manage result slips.
- The server checks upload paths, size, type and file contents, limits upload
  requests and issues download links. It saves the file record and completes
  the upload together. Erasure runs through the web service, checks storage
  before and after deletion and retries unfinished cleanup.
- Fixed kiosk access through navigation, restarts, app switching, menus,
  PIN resets and Siri shortcuts. Protected sensitive screens in screenshots
  and app previews.
- Restricted web origins, strengthened password defaults and added a separate
  secret for push requests. CI added dependency and credential scans, pinned
  actions, reduced permissions and tests for Edge functions, migrations,
  database permissions and storage rules.
- Limited analytics events and parent device registrations per user.
  Apple and Firebase notification delivery now handle configuration errors,
  timeouts and expired device tokens independently.
- Mobile apps discard pending attendance from mixed or unidentified accounts,
  check the owner before sync and clear local marks at sign-out.

## 1.1.1 — 2026-07-21

- With past sessions enabled, authorised staff on iOS and Android can add
  or edit a previous class, correct attendance online and add a student to
  one session without changing enrolment.
- Added the staff website under `/mobile/`. Staff can manage classes,
  students and enrolments, run sessions, take attendance and enter notes
  and grades according to their role. The admin sign-in board marks late
  arrivals the same way as the mobile apps.
- With `parent_portal` enabled, parents on iOS and Android can see attendance,
  submit results as text, check whether staff acknowledged them and message
  the centre about each child. Study Space attendance stays private.
- On the web, the same switch allows file uploads and messages. Admins can
  reply, mark messages read and acknowledge results in `/messages` and
  `/result-slips`. Migration 035 added upload and message permissions, indexed
  conversations and kept messages separate for parents linked to the same child.
- Admins can link or unlink students and parent accounts on `/users`.
- The **Activity** feed shows names and which fields changed.
- All three apps save the student and the admin’s consent confirmation
  together. The database blocks direct student inserts and consent edits.
- Tightened checks on tutor access to grades, Study Space exclusions from
  reports and exports, account invitations and kiosk shortcuts.
- Removed student identifiers from push notifications, analytics error details,
  and successfully synced Android offline-attendance cache entries.
- Erasing or anonymising a record removes the student’s photos and result
  slips from storage. Migration 038 later added retries for scheduled cleanup.
- Added regression coverage for kiosk App Intent authorization, analytics
  redaction, and Android offline-cache cleanup.
- Release preparation lists changes since the previous build and waits for
  the maintainer to choose a version before updating files.

## 1.1 — 2026-07-16

- Added opt-in biometric app unlock on iOS and Android, including Face ID or
  fingerprint protection for kiosk administration.
