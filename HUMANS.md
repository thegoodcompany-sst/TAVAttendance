# Centre decisions and handoffs

**Real student data waits for privacy sign-off. The centre lead decides pilot GO.**
Production changes, releases and feature switches each need separate approval.

The numbers match the original ledger, including both uses of §38 and §59.
Dated checks describe that day only. Earlier receipts are in Git at
`30e22bd:HUMANS.md`.

## Before enrolment · 2026-07-12 and 2026-07-13

- [ ] **§1, §25, §40, §46** Appoint and register the Data Protection Officer
  (DPO). Publish a business contact and replace the placeholders in the
  [notice](docs/pdpa/DATA_PROTECTION_NOTICE.md) and [consent pack](docs/pdpa/CONSENT_PACK.md).
- [ ] **§2, §47, §69** Obtain DPO and legal approval for the notice,
  [retention schedule](docs/pdpa/DATA_RETENTION_SCHEDULE.md) and
  [breach plan](docs/pdpa/DATA_BREACH_RESPONSE_PLAN.md) before removing draft
  labels. Confirm the seven-year period. Small classes can make pseudonymised
  attendance identifiable. Decide when retaining session history is justified
  and when a request requires hard erasure.
- [ ] **§6** Sign the Supabase data processing addendum and file it.
- [ ] **§7, §23** Have a native speaker review the Simplified Chinese iOS privacy
  screen. After notice edits, publish the approved new version in
  `policy_documents` and verify the public page and apps show it.
- [ ] **§3, §48, §49** Have counsel confirm guardian consent covers minors and
  all six purposes. Distribute the approved pack and retain each signed form.
- [ ] **§41, §50** Before each child's first class, an admin checks the signed
  form and attests consent in the app. On `/students/import`, verify consent
  for every student in the batch before ticking the box.

## Staff trial and pilot · September 2026 plan

- [ ] **§39, §54b** Confirm the start date and secure roster for two or three
  classes. The approved scope is two months at one centre with fewer than 50
  children. Record sessions, expected attendance and devices. Assign centre
  and desk leads, tutors and a product observer who does not run the session.
- [ ] **§53, §54, §55** Give staff the [guide](docs/test-kit/STAFF_GUIDE.md)
  and access to the isolated synthetic demo. Use it for orientation and optional
  screenshots. Keep trial records out of production.
- [ ] **§42, §63** Before handover, launch the approved TestFlight build on
  the centre iPad. Verify admin coverage, device lock, Guided Access and a
  staff-only kiosk PIN. The PIN leaves a full admin session on the device.
  Resolve the remaining risk with a restricted kiosk identity and server
  permissions. Confirm the device protections available for each kiosk key.
- [ ] **§54b** Resolve §62–§64 and prove a delayed offline mark cannot replace
  a newer correction on the installed build. Run the
  [pre-pilot checklist](docs/test-kit/PRE_PILOT_CHECKLIST.md) with the desk,
  tutors and web admin. Prepare paper rosters and a private exception register.
  Rehearse switching to paper when the kiosk loses connectivity and reconciling
  tutor pending marks before sign-out or closure. Record the lead's dated
  GO or NO-GO there. Limit the pilot to today's kiosk, tutor roster and dashboard.

## Accounts and operations · 2026-07-21 review

- [ ] **§20, §31, §61** Recheck hosted Auth. Keep public and email signup
  disabled, require 12 characters with upper and lower case, digit and symbol,
  and secure password changes. Verify the web server's site URL and service
  role configuration. Check uptime monitoring and status subscriptions.
- [ ] **§4, §51** Record the decision to fund leaked-password protection and
  enable it, or accept the risk in writing.
- [ ] **§62** Before production admin use, implement and test TOTP enrolment,
  challenge and recovery on web and mobile. Require AAL2 for privileged
  database access.
- [ ] **§21, §22** Verify the superadmin UUID belongs to the intended admin.
  Review any transfer and confirm the former account loses access. Test both
  web navigation layouts and a permitted change across reload in staging.
  Another admin should have no link and receive 404 at `/feature-flags`.
- [ ] **§9, §65** Set the same dedicated Storage cleanup secret in Edge and
  Vault. Deploy `cleanup-student-storage` and verify its 15-minute schedule.
  In staging confirm erasure clears the queue and private objects, and that
  cleanup removes abandoned uploads. Alert on repeated retries, queue entries
  over 30 minutes old and upload intents expired for over 30 minutes.
- [ ] **§10, §11** Activate log and security alerts, review advisors regularly,
  maintain the breach register and revisit the plan annually.
- [ ] **§19, §32, §66** Enable staged secret checks per clone. The database and
  App Review passwords were rotated on 2026-07-27. Confirm team vault custody,
  review historical Auth and database access, and coordinate reviewed cleanup
  of old password history and fresh clones. Public client key rotation is
  optional and separate. Leave its history intact.

## Production decisions and release holds

- [ ] **§35, §67, §81 · 2026-08-26** Required reviewers delayed read-only
  production jobs. Confirm `production-security` has no reviewer or timer,
  retains protected-branch restrictions and holds the secrets exclusively.
  Preserve `main` protection. Cancel superseded waits and verify Remote security
  checks and Advisor watch start on protected `main` without a deployment click.
- [x] **§76 · 2026-09-05** Production checks confirmed atomic sync and clear
  after 060. **Never apply 058 after 060.** It would restore the race. Older
  clients that omit the observed timestamp still need replacement.
- [ ] **§84 · 2026-10-12** Production checks after 061 matched the five
  reviewed definitions, including denial for missing roles. Remote security
  failed on three missing NFC functions before structural comparison. The web
  audit reported four high findings. Confirm separate approval for dependency
  updates and record the fresh audit and build results.
- [ ] **§60, §82** Reconcile the original 038 security and Storage checklist
  against live grants and policies. Hold dependent releases until schema,
  security, drift and advisor checks pass. A failed check gives no permission
  to deploy NFC.
- [ ] **§87 · 2026-10-23** The December local rehearsal reproduced four
  pre-062 races. After reapplication, 24 cases passed for assigned tutors
  and substitutes. Confirm the same behavior on two installed clients.
- [ ] **§77 · 059 remains on hold.** Wait for 2026 pilot evidence and explicit
  production approval. If authorized, **immediately reapply 061 then 063
  after 059**, even if previously applied. Verify role checks and Study Space
  exclusions before any NFC use. Keep `nfc_sign_in` off.
- [ ] **§78, §79** After approval, provision a dedicated `arrival_station`
  account exclusively on the [station](station/README.md). Buy and image the
  box, reader and compatible cards. Keep admin and service credentials off it.
- [ ] **§80** NFC activation requires a separate decision after pairing,
  hardware, the iPad name override and paper fallback pass a centre drill.
- [ ] **§68, §82** Test authenticated CSV import and superadmin ZIP export
  with synthetic data. Retry only corrected skipped rows. Allow for changes
  between exported tables. After an approved release, verify live CSP origins,
  HSTS, framing, referrer, permissions and content-type protections.

- [ ] **§89 · 2026-12-12** Before any dependent release, review and approve the
  pending schema changes. Verify 062 (session closure), 063 (tuition-only
  family data), 064 (kiosk reads and saves), 065 (session preparation),
  066 (web account details), 067 (student imports), 068 (dismissal safety),
  069 (app health), 070 (role checks), 071 (attendance trends), 072
  (client access), 073 (tutor and substitute checks), 074 (staff dashboard),
  075 (preserve hidden notes) and 076 (tutor directory) in order. Save the
  existing grants on profiles, grades and dismissals before 072 so a rollback
  preserves prior access. Verify protected production reports and run
  Advisor watch for the reviewed commit. Leave 059 on hold.
  Compare a busy class arrival on real iPad and Android devices, check
  the correction prompts and verify the result on the website. Confirm the
  desk can still switch to paper during a network outage.
  For 076, the Substitute picker reads `get_tutor_directory()`: confirm a
  signed-in tutor sees peer teachers, a chosen substitute persists, and a
  parent account cannot reach the picker. Local evidence is a throwaway
  Postgres apply, the `supabase/tests/tutor_directory_test.sql` regression and
  its revert script; the native builds and device QA stay pending here.

## Device and distribution checks

Use disposable fixtures and authorized test accounts for signed-in checks.

- [ ] **§13, §18, §74 · 2026-08-17** Verify fresh iOS build configuration,
  install, launch and staff sign-in through TestFlight and Firebase. The 1.1.3
  uploads did not prove installation. Legacy iOS build 3 failed kiosk writes.
  Exercise the Android kiosk, parent screens and notification delivery.
- [ ] **§12, §33** On spare devices, verify the existing kiosk PIN and failed
  attempts survive the upgrade. Confirm that losing the key keeps admin
  controls locked. Test iOS owner recovery. Agree on a supervised Android
  recovery plan first. Preserve any pending attendance. Verify biometric opt-in
  after changing the PIN. Test all seven Siri shortcuts as admin, including
  absence confirmation, spoken counts and kiosk launch. Check signed-out and
  non-admin refusals.
- [ ] **§38 (Android), §44, §45** Securely back up Android signing materials.
  Confirm Singapore availability, synthetic iPhone and iPad screenshots,
  privacy labels and review access in App Store Connect. Request unlisted
  distribution and await Apple's reply before review. Keep release manual.
- [ ] **§83 · 2026-09-20** Duo checks covered signed-out layouts only. Arrange
  signed-in test sessions on a Mac for admins, tutors and parents. Check
  folding, split views, bulk actions, errors, recovery and replay. Verify camera permission,
  QR and biometrics on hardware. Test interrupted prompts, account changes
  and a fresh unlock with strong biometrics on Android 8–10 and the combined
  device credential prompt on Android 11 or later. On an Android 8 device
  previously set up with only a passcode, confirm password access after
  signing out. Cancel sign-out with offline marks and check they still sync.
- [ ] **§85 · 2026-10-19** Install the fix on the presentation device. In the
  iOS demo, tap the lock, cancel, unlock, confirm ADMIN, relock and test a
  different four-digit entry. Keep this check isolated from real kiosk access.
- [ ] **§64, §82, §86 · 2026-10-23** On both shared devices test plaintext
  queue migration, tampering and account isolation. Check Android Auth and
  PKCE migration. Verify online and offline corrections, competing edits,
  clears and two sessions. Queue 501 changes, interrupt after 500, then retry
  only unacknowledged work. A rejected mark must stay visible after reopening
  while valid marks sync. Successful corrections or clears remove the warning.
  Failed requests retain it.
- [ ] **§88 · 2026-10-25** Run iOS replay tests on a Mac. Pause a batch,
  switch accounts and resume. Repeat with a delayed reply and 501 changes.
  Verify no second batch, stale acknowledgement or work attributed to the
  next account. Confirm the new account syncs normally.

## Separate feature approvals

Each switch affects every client. Confirm readiness on all affected platforms
and relaunch mobile apps after a change.

- [ ] **§16** Decide on photos separately. Before parent access, test assigned
  children only, tuition-only attendance, PDF and image upload, opening and
  acknowledgement, and messages in both directions with a parent account.
- [ ] **§26, §43** Verify Study Space stays out of reports and family views
  across platforms before enabling tracking. Decide individually on tutor
  notes, awards and QR. For QR prepare the printed sheets and iPad camera access.
- [ ] **§17, §38 (Apple), §56, §57** APNs setup was recorded on 2026-07-14.
  Confirm paid-team push capability and entitlement, FCM service credentials
  and a dedicated Edge/Vault invocation secret for `notify-parent`. Verify the
  replacement before retiring the old bearer. Test Android permission, both
  delivery paths and the dismissal and safely-home loop before approving push.
- [ ] **§58, §59** Decide on analytics rollout and verify Android CI, event
  purge, activity and health views. Retrospective sessions were enabled on
  2026-08-06. Staff practice on devices remains useful.

## Notes from completed checks

- **§5, §8** Earlier checks confirmed Singapore residency and backups and
  a scheduled daily retention purge.
- **§14, §24, §28, §29, §30, §34, §36, §37, §52, §59 (034)** July 2026
  records cover schema reconciliation, Android setup, demo cleanup, web
  privacy controls and the 034 authorization change.
- **§70, §71, §72, §73** Production checks from 2026-07-31 through 2026-08-17
  covered 054–057, including attendance clearing, informed absence and
  rejection of NRIC and FIN numbers in messages.
- **§75 · 2026-10-29** Advisor review accepted 46 findings and retired 19
  stale entries. Service-only tables denied clients with zero policies.
  Authenticated helpers and guarded functions served policies and clients.
  Remaining findings covered provenance foreign keys and indexes retained
  for planned queries.
