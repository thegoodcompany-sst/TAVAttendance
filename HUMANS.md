# HUMANS.md — actions only a human can complete

Some PDPA (and related) compliance and operational steps cannot be done in code or by an agent.
They need a person with organisational authority, legal judgement, or access to dashboards/contracts.
**Many technical controls are in place; the unchecked production and governance
gates below remain mandatory before they can be relied on.**

Tracking key: ☐ = to do · ☑ = done. Owner: the Centre's Data Protection Officer unless noted.

---

## A. Must-do for PDPA compliance

### ☐ 1. Appoint a Data Protection Officer (DPO) — *s11(3), mandatory*
Designate a DPO and **publish a business contact** (name/role + email/phone). Then fill it into:
- `docs/pdpa/DATA_PROTECTION_NOTICE.md` (the "Data Protection Officer" line), and
- the in-app notice: update the `policy_documents` row (see §B for how to re-publish).

### ☐ 2. Legal/DPO sign-off on the governance documents
Review and approve, then mark as published (remove "DRAFT"):
- `docs/pdpa/DATA_PROTECTION_NOTICE.md`
- `docs/pdpa/DATA_RETENTION_SCHEDULE.md`
- `docs/pdpa/DATA_BREACH_RESPONSE_PLAN.md`
The 7-year retention period and the consent-for-minors approach in particular should be confirmed
with counsel.

### ☐ 3. Confirm the consent wording is legally valid for minors
We record parent/guardian consent by **admin attestation** (the Centre collects consent offline at
enrolment and an admin attests in-app). Confirm the **paper/portal consent form** parents sign
covers all purposes in the notice, and keep those signed forms on file.

### Leaked-password protection — not possible on the free plan
Auth → Providers → Password → "Leaked password protection" (HaveIBeenPwned) requires a paid
Supabase plan. Not actionable until the project is upgraded.

### ☑ 5. Verify data residency (region) — DONE
Confirmed the live Supabase project region is Singapore (ap-southeast-1) and backups/replicas
do not leave Singapore, via Dashboard → Project Settings → General/Infrastructure.

### ☐ 6. Sign the Supabase Data Processing Addendum (DPA)
Supabase is a data intermediary. Execute their DPA and record it in the accountability file.
(Reference: https://supabase.com/legal/dpa)

---

## B. Operational follow-ups

### ☐ 7. Re-publish the in-app notice after edits
The app shows the notice from the `policy_documents` table. After editing the source doc, publish a
new version:
```sql
UPDATE policy_documents SET is_current = false WHERE doc_type='data_protection_notice';
INSERT INTO policy_documents (doc_type, version, title, body)
VALUES ('data_protection_notice', '1.1', 'TAVA Attendance — Data Protection Notice', '<new text>');
```

### ☑ 8. Retention purge job (pg_cron) — DONE
`pg_cron` is enabled and the daily job `pdpa-daily-purge` (18:20) is scheduled and active. Verify:
```sql
SELECT * FROM cron.job WHERE jobname='pdpa-daily-purge';
SELECT purge_expired_personal_data();  -- safe to run manually; returns counts
```
If the project is ever restored/migrated and pg_cron is missing, re-run `011_pdpa_compliance.sql`
or schedule the job manually.

### ◐ 9. Deploy and monitor scheduled Storage object cleanup
Migration 038 durably queues every anonymise/erase/wipe prefix before database
links disappear. `cleanup-student-storage` recursively removes both private
buckets, retries failures, and deletes a queue row only after verification. It
also claims and deletes expired signed-upload intents and abandoned objects
without racing a valid atomic finalization.
Before production release:

1. Generate one high-entropy value and set it as the Edge secret
   `STORAGE_CLEANUP_INVOKE_SECRET` and Vault secret
   `storage_cleanup_invoke_secret` (never commit or paste it into a shell
   history).
2. Deploy `supabase/functions/cleanup-student-storage` with migration 038's
   `verify_jwt = false` config; the dedicated header secret is its auth layer.
3. Verify `cron.job` contains active job `student-storage-cleanup` on `*/15 * * * *`.
4. Alert on old rows or repeated attempts:
   `SELECT student_id, requested_at, attempts, last_error FROM student_storage_cleanup_queue WHERE requested_at < now() - interval '30 minutes';`
   Also alert on overdue upload intents:
   `SELECT path, actor_id, expires_at, cleanup_claimed_at FROM result_slip_upload_intents WHERE expires_at < now() - interval '30 minutes';`

### ☐ 10. Turn on Supabase log/security alerting
Enable log drains/alerts and review `get_advisors` (security + performance) regularly — this backs
the Data Breach Response Plan's detection step.

### ☐ 11. Maintain the breach register
Keep `docs/pdpa/DATA_BREACH_RESPONSE_PLAN.md`'s register up to date; review the plan annually.

---

## C. App Intents / Siri (PR #1, merged 2026-06-24)

### ☐ 12. End-to-end Siri / Shortcuts voice testing (cannot be automated)
The build compiles and all 7 intents pass App Intents metadata validation, but spoken
invocation needs a real device/Siri and a signed-in **admin** session (the kiosk is admin-only).
On an admin-signed-in build, verify in the Shortcuts app + Siri:
- "Sign in <student>" → marks On Time/Late; spoken status matches the kiosk card.
- "Mark <student>'s attendance" → Siri prompts for status; "Absent" asks for confirmation first.
- "Is <student> here today?" / "What's <student>'s attendance rate?" / "How punctual is <class>?"
  / "How many students have signed in?" → spoken numbers match Student Profile / kiosk / punctuality.
- "Open the sign-in kiosk" → app opens on the Sign-In tab.
- Signed-out / non-admin caller → friendly spoken error, no crash.

### ☐ 13. Wire Supabase credentials into the iOS build
Decide how the two credentials reach the Info dictionary on a fresh checkout: add
`SUPABASE_PROJECT_URL` / `SUPABASE_ANON_KEY` to `iOS/project.yml` `info.properties` as
`$(SUPABASE_PROJECT_URL)` / `$(SUPABASE_ANON_KEY)`, and make sure the `//` in the `https://` URL in
`Config.xcconfig` is escaped (an unescaped `//` is read as an xcconfig comment). Left for a human
since it touches credential wiring / security setup.

---

## D. Migrations & feature flags

### ☑ 14. Finish applying migrations 012–015 to the live project — DONE (2026-07-09)
Full drift reconciliation completed via MCP `apply_migration`, in order:
`005_backfill_prod_columns` (late_reason, recurrence_rule/_end_date) →
`004_security_fixes_backfill` (profiles policies; 004 had never been applied — prod still had the
world-readable profiles policy AND the self-role-escalation WITH CHECK) → `013_audit_fixes` →
`014_feature_tables` (with a `DROP FUNCTION get_session_roster(uuid)` prereq, 42P13) →
`015` re-applied (restores its study-space filters over 014's function versions) →
`005_backfill_parent_link_fns` → `016_security_fixes` → `017_advisor_followups`.
Verified: all gate queries in `.claude/skills/tava-prod-drift-campaign` passed; advisors show only
the accepted WARNs. Prod now matches migrations 001–017.

### ☑ 59. Apply migration 034 (privacy/authorization hardening) to prod — DONE (2026-07-17)
Applied via MCP `apply_migration` after verifying all 21 prerequisite functions and the current
data-protection notice existed in prod. Adds `create_student_with_consent` RPC + restrictive
insert/consent policies, removes the `handle_new_user` bootstrap-admin exception, excludes Study
Space from the export/punctuality RPCs, scopes tutor grade access, and pins SECURITY DEFINER
search_paths. Migration's own ASSERT block passed; unblocked the PR #3 drift detector (was failing
on the missing RPC). Reverse script: `supabase/migrations/down/034_privacy_authorization_hardening.sql`.

### ☐ 16. Flip feature flags when each feature is ready
Features ship OFF. Enable per platform-ready feature:
```sql
UPDATE feature_flags SET enabled = true WHERE key = 'parent_portal';      -- PROD-01
UPDATE feature_flags SET enabled = true WHERE key = 'student_photos';     -- PROD-04
UPDATE feature_flags SET enabled = true WHERE key = 'push_notifications'; -- PROD-02
```
Before enabling `parent_portal`, verify with a real parent account: assigned children appear;
attendance excludes Study Space; a PDF/JPG/PNG result slip uploads and opens; a parent message
appears at admin `/messages`; an admin reply appears in the parent thread; acknowledgement appears
on the parent slip. Migrations 035–036 and the web deployment are live as of 2026-07-17.

### ☐ 17. Provide APNs credentials for push (PROD-02) — configs DONE 2026-07-14, flag still OFF
1. ☑ Function secrets set 2026-07-14: `APNS_KEY` (AuthKey_U968QPQQ67.p8), `APNS_KEY_ID=U968QPQQ67`,
   `APNS_TEAM_ID=DUU8J39BA7`. `APNS_TOPIC` defaults to `com.tava.TAVAttendance`; `APNS_HOST`
   defaults to prod (`api.push.apple.com`) — set `https://api.sandbox.push.apple.com` for dev builds.
2. ☐ With migration 038, replace the project-wide bearer with one high-entropy
   dedicated value stored as Edge secret `NOTIFY_PARENT_INVOKE_SECRET` and Vault
   secret `notify_parent_invoke_secret`. Remove the obsolete
   `notify_parent_service_key` after the new function is verified.
3. ☐ Enable Push Notifications on the App ID (§38), set `FCM_SERVICE_ACCOUNT` (download the
   service-account JSON from Firebase Console → Project settings → Service accounts, then
   `supabase secrets set FCM_SERVICE_ACCOUNT="$(cat <file>.json)"`), then flip
   `push_notifications` per §16.

### ☐ 18. Finish the Android port UI follow-ups
iOS, web, and Android all compile; `testDebugUnitTest assembleDebug` passed in
the 2026-07-21 security review. Complete the remaining physical-device Compose
parity items listed in `Android/PORTING_NOTES.md` (kiosk UX + parent screen + FCM).

### ☐ 19. Enable the secret-scanning pre-commit hook (DEVOPS-03)
Per clone: install Gitleaks (`brew install gitleaks`), then run
`git config core.hooksPath .githooks`. The hook scans staged changes with the
same provider + human-password rules as CI and reports only file/rule locations;
its dependency-free fallback still blocks common passwords, JWTs, Supabase keys,
and credential-bearing database URLs without printing matched values.

### ☐ 20. Mirror/verify production Supabase `[auth]` + monitoring (DEVOPS-04/05)
Confirm prod auth settings match `config.toml`, and set up the uptime monitor /
Supabase status subscription described in `CONTRIBUTING.md` §6.

---

## E. Superadmin feature-flags web section

A `/feature-flags` admin page lets the superadmin toggle the `feature_flags`
rows from the web dashboard. Migration 038 stores that authority as one auth
user UUID in `security_principals`; both the app and database RLS call
`is_superadmin()`. Email is used only for the one-time migration lookup and is
not an ongoing authorization boundary.

### ☐ 21. Verify/rotate the database superadmin principal after migration 038
Verify the row points to the intended current admin UUID:

```sql
SELECT sp.user_id, p.full_name, p.role, u.email
FROM security_principals sp
JOIN profiles p ON p.id = sp.user_id
JOIN auth.users u ON u.id = sp.user_id
WHERE sp.capability = 'superadmin';
```

Rotate it only in a reviewed SQL transaction by updating `user_id` to another
existing admin UUID, then verify the old account cannot call `is_superadmin()`.
There is no `SUPERADMIN_EMAIL` Vercel setting anymore.

### ☐ 22. Repeat manual sign-in verification after migration 038
Cannot be automated (requires Supabase auth + accounts). With the web app running:
- Sign in as `edmund@thegoodcompanysg.dev`: a **"Feature Flags"** link appears in the
  sidebar (and mobile nav); `/feature-flags` lists the seeded flags
  (`parent_portal`, `push_notifications`, `student_photos`, `study_space_tracking`); toggling a flag persists
  across a page reload.
- Sign in as a **different admin**: no "Feature Flags" link, and visiting
  `/feature-flags` directly returns a **404**.

### ☐ 23. Review the Chinese (Simplified) UI translations
iOS localization uses a String Catalog (`iOS/TAVAttendance/Localizable.xcstrings`) with
**English source + best-effort `zh-Hans` translations** for the Privacy Notice screen. The
notice term is set to **"数据保护声明"** (data protection notice) to match
`docs/pdpa/DATA_PROTECTION_NOTICE.md`. A native speaker should review overall wording
before shipping. Edit translations in Xcode's String Catalog editor (open `Localizable.xcstrings`).
Strings covered: Loading…, Version %@, Notice Unavailable, Privacy, Done, Privacy Notice, and the
two load-failure messages. Other app screens are not yet localized — adding them is the next step.

---

## F. Study Space tracking (2026-06-26)

### ☑ 24. Apply migration `015_study_space_and_notice.sql` to the live project — DONE
Applied to prod 2026-06-27 via MCP `apply_migration` (plus the `students.avatar_url` prereq) —
see §14. Kept for the record; original text below.
Adds `classes.is_study_space` + the singleton Study Space class, seeds the
`study_space_tracking` flag (OFF), adds `get_study_space_roster`, excludes study space from
`attendance_summary` + `get_roster_for_date`, and publishes Data Protection Notice **v1.1**.
The notice and flag parts are independent of the §14 work, but verify the column/function
changes apply cleanly against the live schema first (use a dev branch if unsure).
Paired down migration: `supabase/migrations/down/015_study_space_and_notice.sql`.

### ☐ 25. Finish DPO contact on the v1.1 notice — *ties into §1/§2*
The v1.1 notice names **Talent Beacon** as the controller and `admin@talentbeacon.org` /
209 Bukit Batok Street 21, #01-182 as the contact, but the **DPO name/role** is still a
placeholder in `docs/pdpa/DATA_PROTECTION_NOTICE.md` and the seeded `policy_documents` v1.1 body.
Fill it in and get legal/DPO sign-off (removes "DRAFT v1.1").

### ☐ 26. Flip `study_space_tracking` when the Study Space feature is ready
Ships OFF. Enable per §16 (or via the superadmin `/feature-flags` page) **only after** the
Android + web ports land, so study-space sessions never exist before every reporting surface
excludes them:
```sql
UPDATE feature_flags SET enabled = true WHERE key = 'study_space_tracking';
```

### ☑ 28. Unblock the full Android build/test on this machine (environment) — DONE
JDK 17/21 blocker resolved, see §34. `./gradlew testDebugUnitTest` (includes `DayAwareKioskTest`)
and `assembleDebug` both pass with Temurin 21 (verified 2026-07-21).

---

## G. Refactor follow-up (2026-07-03)

### ☑ 29. Decide whether to wire `PdpaPanel` into the web student detail page — DONE (see §52)
`web/app/(admin)/students/[id]/pdpa-panel.tsx` (plus `getStudentConsent` and the
withdraw/anonymise/erase/export actions behind it) has never been imported by
`students/[id]/page.tsx` — it looks like the panel was built and never wired in.
It is the s16/s21/s25 PDPA machinery, so it was deliberately NOT deleted in the
2026-07 refactor. Decide: wire it into the student page (one import + render), or
schedule it with the PDPA app-UI work.
**2026-07-10: deliberately left unwired for demo day** — it puts destructive
Erase/Anonymise buttons on the exact page being demoed. Wire it after the demo.

---

## H. Security audit follow-up (2026-07-06)

Code/migration fixes from the 2026-07-06 audit are committed (migration `016_security_fixes.sql`,
iOS/Android/web patches). These remaining items need a human with dashboard/prod access.

### ☑ 30. Apply migration `016_security_fixes.sql` to the live project — DONE (2026-07-09)
Applied as part of the §14 reconciliation. Gate output:
`SELECT reloptions FROM pg_class WHERE relname='attendance_summary';` → `{security_invoker=true}`
(the leak is closed); study-space rows in `attendance_summary` → 0; `handle_new_user` is
SECURITY DEFINER with pinned search_path and defaults new users to least-privilege `parent`;
`sync_attendance` catches only SQLSTATE `TA001`; dismissals FKs cascade. Migration `017`
(advisor follow-ups: search_path pin on `check_session_not_ended`, anon revokes on
`class_punctuality` + parent-link fns) was added and applied the same day.

### ☑ 31. Disable public sign-ups in the prod Supabase dashboard — DONE
Auth → Providers → Email → turned **OFF** "Allow new users to sign up". Every account is created by
admin invite; public signup + metadata role was the admin-escalation vector. `supabase/config.toml`
is already set to `enable_signup = false` for local, but prod auth is dashboard-controlled.
(Migration 016 also hardens `handle_new_user` so metadata can no longer mint privileged roles even
if signup is on, and `web/app/actions/invite.ts` now sets the invited role via the service role
after creation — but keep public signup off as defence in depth.)

### ☐ 32. (Optional) Rotate the Supabase anon key
The public GitHub history contains the **anon** key (not service_role) — public-by-design, security
rests on RLS, so rotation is not strictly required. If you want defence-in-depth, rotate to the new
publishable/secret key pair in the dashboard and update all three platforms' config. History rewrite
is pointless (the key is legitimately shipped in every client).

### ☐ 33. iOS kiosk PIN — confirm Keychain migration on a real device
If the iOS fix moved the kiosk PIN hash from UserDefaults to Keychain, verify on a physical iPad that
an existing PIN still validates after upgrade and that a restored/migrated device isn't permanently
locked (the pre-fix bug). If the migration was deferred (left as a TODO), the UserDefaults+idfv
lock-out risk remains — see the `ponytail:` note in `GlobalKioskView.swift`.

### ☑ 34. Install JDK 17 or 21 to unblock Android unit tests — DONE
`brew install --cask temurin@21` installed; `./gradlew test` (including `DayAwareKioskTest`)
now runs on this machine.

### ☐ 35. Add CI secrets so the drift-detector job runs (GitHub → repo Settings → Secrets and variables → Actions)
- `TAVA_DB_URL` — prod Postgres connection string (Supabase Dashboard → Connect → Session pooler URI)
- `SUPABASE_ACCESS_TOKEN` — a Supabase personal access token
- `SUPABASE_DB_PASSWORD` — the prod database password

If these are absent, the production security jobs now fail closed rather than
skipping. `SUPABASE_ACCESS_TOKEN` also arms the weekly `Advisor watch` workflow
(added 2026-07-13), which diffs Supabase security/performance advisors against
`scripts/advisor-accepted.json` and fails on new findings.
Heads-up: the first `supabase db diff --linked` run may surface residual diff left over from the
2026-07-09 reconciliation — triage that output before treating the job as a hard gate.

**Status 2026-07-10 (end of day): fully live and green.** Secrets added; both halves run on
every push — the web-schema check and a live-to-live `db diff` (prod vs a replayed local DB;
the shadow-based `--linked` mode false-positives on the `security_invoker` view). Privilege
statements are filtered as hosted default noise only after the read-only
`scripts/prod-security-check.sql` assertions prove critical grants, RLS,
Storage limits/policies, triggers, and service-only RPCs; structural DDL fails.
The new assertions are in the 2026-07-21 working tree and are expected to fail
against production until migration 038 is deliberately applied (§60).

### ☑ 36. Decide: fix the invalid syntax in migration 005 to make the chain replayable — DONE (2026-07-10)
Approved and fixed: 005's two `CREATE POLICY IF NOT EXISTS` became `DROP POLICY IF EXISTS` +
`CREATE POLICY`; the CI shadow-provisioning skip was removed. Bonus find while fixing: prod had
NO substitute-tutor policies at all (the reconciliation missed them) — restored as migration
018 (applied to prod, verified). Original item below for the record.

### Original §36 text
CI's `supabase db diff` found that `005_sprint_features.sql` uses `CREATE POLICY IF NOT EXISTS`,
which is not valid Postgres — the migration chain cannot be replayed onto a fresh database
(shadow DB, new dev machine, disaster recovery), and the native drift diff can't run.
Prod never executed this file as-is (its 005 content arrived via the 2026-07-09 timestamped
backfill migrations), so editing the file would not obscure what prod ran — but it breaks the
"never edit an existing migration" rule, so it needs your sign-off. If approved: replace each
`CREATE POLICY IF NOT EXISTS` with `DROP POLICY IF EXISTS …; CREATE POLICY …` (same end state),
then remove the shadow-provisioning skip in `.github/workflows/ci.yml`. Until then the CI db-diff
step logs a warning and skips.

---

## I. Demo day (2026-07-11)

### ☑ 37. After demo day: flip `test_mode` OFF and delete the demo data — DONE 2026-07-12
Done via agent session 2026-07-12: `test_mode` OFF; all 4 demo sessions (Jul 10 **and**
11 — the "Lycia" classes), their 12 attendance records and 9 dismissals deleted; the 4
duplicate demo classes + 12 enrollments deleted per Edmund's instruction. Verified:
0 sessions ≥ 2026-07-10 remain, guard trigger re-enabled, `parent_portal` /
`student_photos` were already OFF. Original context:
Migration 020 seeded the `test_mode` flag **ON** so the Saturday demo works (kiosk
shows all classes regardless of weekday; analytics shows all days). After the demo:
```sql
UPDATE feature_flags SET enabled = FALSE WHERE key = 'test_mode';
DELETE FROM attendance_records
 WHERE session_id IN (SELECT id FROM sessions WHERE session_date = '2026-07-11');
DELETE FROM sessions WHERE session_date = '2026-07-11';
```
The DELETEs are load-bearing, not cosmetic: `attendance_summary` and the monthly-drop
analytics aggregate **all** dates, so leftover Saturday rows would permanently skew
real students' attendance percentages. Also flip `parent_portal` / `student_photos`
back OFF if they were turned on for the demo (§16).

### ☐ 38. Enable Push Notifications capability on the App ID
**Blocked on a paid Apple Developer Program membership** — personal teams cannot
sign the Push capability at all ("Personal development teams … do not support the
Push Notifications capability", hit 2026-07-11), so the `aps-environment`
entitlement was removed from `iOS/project.yml` that day to unblock device builds
(the restore snippet is commented in the file). Once on a paid team:
Apple Developer portal → Identifiers → `com.tava.TAVAttendance` → enable Push
Notifications, then restore the commented `entitlements:` block and rerun
`xcodegen generate`.

---

## J. Go-live: test batch (planned 2026-07-12, date TBD)

Launch bar (Edmund's decision): **full PDPA close-out before any real student data.**
MVP scope: kiosk sign-in + tutor roster marking + admin web dashboard; nothing parent-facing.
Plan details: `PDPA_COMPLIANCE.md` §4c + agent memory `project_launch_plan`.

### ☐ 39. Provide the launch date and the roster CSV
2–3 test-batch classes. The CSV (any format) gets inserted directly via SQL — send it
to the agent when it arrives.

### ☐ 40. Appoint the DPO and finish the notice (same as §1/§2/§25)
Still the hard blocker for the launch bar: DPO name/contact into the notice, then
legal/DPO sign-off on the three `docs/pdpa/` documents.

### ☐ 41. Attest consent per student before their first class
Decision 2026-07-12: consent is collected offline and an admin attests it **in-app**
before that student's first session. Easiest path: import the roster CSV via
**`/students/import`** on the dashboard — its attestation checkbox writes a granted
`consent_records` row per created student automatically (QA-verified 2026-07-12:
the erase/anonymise/export backend all pass; the export now includes grades, mig 025).

### ☐ 42. Kiosk iPad setup on launch day
Signed in as an **admin** account (RLS makes a tutor login useless for the kiosk),
kiosk PIN set, and the current TestFlight build installed and launch-tested.

### ☐ 43. Flip the new feature flags when ready (migration 026, all OFF)
Shipped dark 2026-07-12; flip via the superadmin `/feature-flags` page when the
preconditions hold. A flag is global — every platform must handle it first.

- [ ] `session_notes` — flip once tutors want it; iOS + Android + web all handle it.
- [ ] `qr_sign_in` — print the student QR sheet from the dashboard first
      (`/students` QR page, visible once the flag is ON — so flip, print, done).
      iOS kiosk needs camera permission granted on the iPad on first scan.
- [ ] `awards` — web-only admin page; flip whenever you want to start recording awards.

### ☐ 44. App Store submission — remaining blockers (2026-07-13)
Version 1.0 in App Store Connect is staged: metadata, age rating, free pricing (base SGP),
build 3 attached, release type MANUAL, review demo account
with an admin role in production Supabase. Keep its identifier and password only in App Store
Connect and the team password manager. The production account password was rotated and the
App Review credentials were synchronized through `asc` on 2026-07-27; the former plaintext
password remains in Git history but no longer authenticates.
`asc validate --app 6790169580 --version 1.0` reports two blockers:

- [ ] **Availability** — run `asc web auth login --apple-id <your Apple ID>` once
      (interactive 2FA), then Claude can run
      `asc web apps availability create --app 6790169580 --territory SGP --available-in-new-territories false`.
      Or set it in ASC → Pricing and Availability.
- [ ] **Screenshots** — at least one device size (6.9" iPhone + 13" iPad since the app
      supports iPad). Take on device/simulator signed in as the review account — do NOT
      screenshot real student names (PDPA).
- [ ] **App Privacy labels** — dashboard-only: https://appstoreconnect.apple.com/apps/6790169580/appPrivacy
      (declares: name, contact info; linked to identity; not used for tracking).

### ☐ 45. Request unlisted app distribution from Apple
After §44 is done and the app is submittable, fill in the request form at
https://developer.apple.com/support/unlisted-app-distribution/ with app ID 6790169580.
Apple replies by email; only then submit for review. Release stays MANUAL, so approval
will not auto-publish.

---

## Notes
- Accepted/intentional advisor warnings (reviewed 2026-10-29, §75): helper
  predicates (`is_admin()` / `is_parent()` / `is_tutor()` / `is_superadmin()` /
  `is_feature_enabled()` / `parent_owns_student()` / `tutor_owns_class()` /
  `substitute_covers_session()` / `student_is_enrolled_for_session()` /
  `tutor_can_read_student_photo()`) and self-guarding client RPCs are
  `SECURITY DEFINER` and executable by `authenticated` **by design** — RLS
  policies and the Data API need them; each RPC still checks role, feature
  flag, and ownership. `export_student_personal_data` stays on that path.
  `anonymise_student` / `erase_student` / `wipe_operational_data` were revoked
  from `authenticated` in 038 (service-only `_secure` replacements).
  Service-only tables with RLS and **zero policies** (`rate_limit_events`,
  `attendance_mutation_receipts`, `device_tokens`, `result_slip_upload_intents`,
  `security_principals`, `student_storage_cleanup_queue`) deny
  anon/authenticated; `service_role` uses `BYPASSRLS`. Do not add client
  policies to "fix" lint 0008.
- The Supabase anon key is public-by-design; rotate it via the dashboard if this repo ever goes public.

## §38 — Firebase App Distribution (Android) — one-time interactive setup

Android release signing + build are wired (2026-07-12). Remaining steps need your Google login:

- [x] `firebase login` — done 2026-07-12.
- [x] App registered; App ID `1:879371219921:android:dc7a8dbf4d8df141bf66f0`
      (now the default in `distribute.sh` — just run `./distribute.sh`).
      Release workflow lives in `.claude/skills/release`.
- [ ] Keep `Android/release.jks` + the `KEYSTORE_*` values in `secrets.properties`
      backed up somewhere safe — losing them means you can't ship an update under
      the same signing identity.

---

## K. Pre-go-live PDPA checklist (2026-07-13)

Consolidated from the prod audit (`docs/pdpa/AUDIT_2026-07-13.md`). The audit confirmed the
technical machinery is in place and matches the docs (consent ledger, export/anonymise/erase RPCs,
current notice v1.1 live and served at the public privacy page, `attendance_summary` still
`security_invoker`, daily purge job active, no new security-advisor findings). **These items are
the human/legal work that must be closed before real student data goes in.** Do them in order.

### ☐ 46. Appoint + register the DPO and put the contact into the notice (blocks §1/§2/§40)
Designate the DPO and publish a business contact. Then fill the name/contact into
`docs/pdpa/DATA_PROTECTION_NOTICE.md` **and** re-publish the in-app notice (bump the
`policy_documents` row per §7). The DPO placeholder currently shows as "[email protected]" on the
public page — it must be a real contact before distributing anything to parents.

### ☐ 47. Legal/DPO sign-off on the three governance docs (same as §2)
Approve and remove "DRAFT" from `DATA_PROTECTION_NOTICE.md`, `DATA_RETENTION_SCHEDULE.md`,
`DATA_BREACH_RESPONSE_PLAN.md`. Confirm the 7-year retention period and the consent-for-minors
approach with counsel.

### ☐ 48. Print + distribute the parent consent pack
`docs/pdpa/CONSENT_PACK.md` is the print-ready parent-facing document (one-page plain-English
summary + a consent form that maps 1:1 to the single `data_collection` consent the system records +
withdrawal instructions). **Fill in the DPO name/contact first** (item 46), then print and hand one
to each parent/guardian at enrolment. Keep every signed form on file.

### ☐ 49. Validate the signed consent form wording covers every notice purpose (same as §3)
Before collecting real signatures, confirm the consent pack's wording covers all six purposes in
the notice and is legally valid for minors (parent/guardian consent).

### ☐ 50. Attest consent per student before their first class (same as §41)
Collect the signed form offline, then have an admin attest it in-app — easiest via
`/students/import` on the dashboard, whose attestation checkbox writes a granted `data_collection`
`consent_records` row per created student. Audit note: the 8 students currently in prod are test
data with only 2 consent rows — do not treat these as real, cleared records.

### ☐ 51. Decide on leaked-password protection (conscious call, not a miss)
Security advisor still flags `auth_leaked_password_protection` as OFF. Per §4 it needs a **paid**
Supabase plan (HaveIBeenPwned check). Either upgrade the plan and turn it on
(Auth → Providers → Password), or accept the risk in writing. Not a blocker, but record the
decision.

### ☑ 52. Confirm PdpaPanel is live on the web student page — DONE (verified 2026-07-13)
The audit found `PdpaPanel` is wired into `web/app/(admin)/students/[id]/page.tsx` (renders consent
ledger + withdraw + export + anonymise/erase). This supersedes the open question in §29 — §29 can
be marked done.

---

## L. TestFlight staff trial (date TBD — waiting on the centre)

The guided test kit is in `docs/test-kit/`:
- `STAFF_GUIDE.md` — everyday how-to
- `TEST_SCRIPT.md` — 15-minute first trial
- `PRE_PILOT_CHECKLIST.md` — readiness / go-no-go before real-student pilot
  (for staff who already know the UI but need exact things to verify)

These are the day-of steps only a human can do.

### ☐ 53. On the confirmed trial morning: seed the demo data
Apply `docs/test-kit/SEED_DEMO_DATA.sql` to prod (5 "Demo …" students + 1 ad-hoc
demo class with fixed UUIDs), and run `docs/test-kit/TEARDOWN_DEMO_DATA.sql` the
same day after the trial, before anyone reads reports — demo rows must not skew
`attendance_summary`. If staff will run Part C (tutor roster) with a tutor login,
fill a real tutor UUID into the commented `class_tutor_assignments` insert first.

### ☐ 54. Hand the staff their access
Give the trial staff the admin login for the kiosk iPad and have them set a kiosk
PIN (the test script walks them through it). Print or send `STAFF_GUIDE.md` and
`TEST_SCRIPT.md`. Before the real-student pilot batch, walk staff through
`PRE_PILOT_CHECKLIST.md` and collect the go/no-go sign-off.

### ☐ 54b. Pre-pilot readiness complete before live student batch
Staff who have finished UI orientation complete `docs/test-kit/PRE_PILOT_CHECKLIST.md`
(data readiness, must-pass kiosk/tutor/web loops, paper fallback, sign-off).
Do not expand from “playing with the app” to real pilot students until the
centre lead ticks GO.

The approved evidence window starts with the September 2026 test and runs for
two months at one centre with fewer than 50 children. Before GO:

- confirm the build contains the reviewed offline correction-ordering fix and
  its delayed-distinct-mutation regression passes;
- disposition the privileged-account and kiosk-session gates in §62–§64;
- name the centre lead, desk lead for each session, tutors, and Edmund as the
  non-operating product observer;
- prepare the approved paper roster and private exception register; and
- record the planned sessions, expected children, participating devices, and
  observation owner so the result has a denominator.

Verified on __________ by __________. Pilot GO / NO-GO: __________.

### ☐ 55. (Optional) richer screenshots for the guide
Only the login screen could be captured safely — the current prod test students
carry real-looking names (PDPA), and the simulator has no scriptable tap tooling.
If you want full screenshots in the guide: capture them manually on the iPad after
§53's demo students are seeded (their names are PDPA-safe), or rename the
name-like test students in prod first.

---

## M. Push notifications: FCM + safely-home loop (2026-07-13, shipped dark)

Migration 030 is applied to prod (dismissal trigger + `mark_safely_home` RPC, both inert);
the `notify-parent` edge function v2 routes iOS→APNs / Android→FCM. Remaining human steps:

### ☐ 56. Create the FCM service-account secret
Firebase console → project settings → Service accounts → **Generate new private key**, then:
```sh
supabase secrets set FCM_SERVICE_ACCOUNT="$(cat key.json)" --project-ref zgikcbsxzjgbigywxbbj
```
Never commit the key. (APNs secrets remain the separate, still-pending §17 items.)

### ☐ 57. Arm the trigger + flip the flag (same Vault step as §17)
Both 021 and 030 triggers stay no-ops until the Vault secret
`notify_parent_invoke_secret` exists (§17 step 2). Then flip `push_notifications` —
but only after the iOS `aps-environment` entitlement is restored (§38 recipe in
project.yml; needs a paid Apple team) — the iOS client code (token registration +
safely-home card) is already in place. iOS loads flags once at sign-in: relaunch
after flipping. On first Android run, the parent must accept the notification
permission prompt (Android 13+).

---

## N. Analytics and observability (2026-07-14, shipped dark)

Migrations 031–033 are applied to prod. Web, iOS, and Android capture code is built behind
the global `analytics` flag; raw events retain for 90 days.

### ☐ 58. Flip `analytics` after the Android CI build is green

Preconditions met 2026-07-14: production web deploy is healthy, iOS XCTest passed 19/19,
and PR #2 CI passed the Android build. The flag remains OFF pending a deliberate rollout.

```sql
UPDATE feature_flags
SET enabled = TRUE, updated_at = NOW()
WHERE key = 'analytics';
```

Verify:

```sql
SELECT key, enabled FROM feature_flags WHERE key = 'analytics';
SELECT jobname, active FROM cron.job WHERE jobname = 'app-events-purge';
```

Then fully relaunch iOS and Android so their once-per-sign-in flag caches reload. Click through
staff screens and confirm `/activity` receives events and `/health` renders without errors.

---

## O. Retrospective sessions (2026-07-21, mobile clients shipped dark)

### ☑ 59. Complete physical-device QA, then enable — FLAG ON IN PROD (verified 2026-08-06)

Verified 2026-07-21: migration 037 applied to prod, self-checks pass;
iOS 1.1.1 build 6 + Android 1.1.1 build 4 shipped with the feature dark.
**2026-08-06 prod check:** `feature_flags.retrospective_sessions.enabled = true`.
Re-verify anytime with:

```sql
SELECT key, enabled FROM feature_flags WHERE key = 'retrospective_sessions';
```

Physical-device QA / staff familiarisation for pilot remains useful, but the
global flag is no longer the blocker. Keep clients relaunched after any future
flag flip so caches reload.

---

## P. Pre-production security review follow-up (2026-07-21)

The code fixes from `docs/SECURITY_REVIEW_2026-07-21.md` are present in the
working tree only. None of these steps authorizes changing production data or
configuration implicitly.

### ☐ 60. Replay and apply migration 038 before deploying the clients

Run a clean local/staging migration replay and every `supabase/tests/*.sql`
regression, then apply
`038_security_boundary_hardening.sql` through the normal reviewed release path.
Do not ship clients that assume the new RLS and Storage boundaries before the
database migration is live. Then run the read-only
`scripts/prod-security-check.sql` gate against production.

### ☐ 61. Mirror the hardened Auth and web environment settings

In the hosted Supabase project, verify public/email signup are disabled, require
12-character upper/lowercase/digit/symbol passwords, enable secure password
changes, and review leaked-password protection. In Vercel, verify server-only
`SUPABASE_SERVICE_ROLE_KEY` and `SITE_URL`. Verify the UUID principal in §21
and install the two dedicated Edge/Vault invocation-secret pairs in §17/§65.

### ☐ 62. Require MFA/AAL2 for privileged accounts

The applications still use password-only Supabase sessions. Add TOTP enrolment,
challenge/recovery UX on web and native clients, then enforce AAL2 in privileged
RLS/RPC paths. Treat this as a production-admin account hardening blocker, not a
claim solved by migration 038.

### ☐ 63. Replace the admin-session kiosk trust model

Every production kiosk must have a PIN and OS device lock before it is handed to
students. Follow up with a least-privileged kiosk identity/server RPC so a kiosk
does not hold a reusable full admin JWT; protect the short PIN verifier with
Keychain/Keystore-backed storage.

### ◐ 64. Encrypt native offline queues and Android auth storage

Migration-038 clients now use a versioned account-owner envelope plus per-row
owner, purge legacy/corrupt/mixed/foreign queues, clear synchronously on
sign-out/account transition, and recheck ownership immediately before sync.
Android auth sessions and PKCE verifiers now migrate into Keystore-backed
AES-GCM storage and synchronously remove the verified plaintext source
(build/unit-test verified 2026-07-26). Physical-device QA must still verify
that migration and the queue's fail-closed account-transition behavior.
The offline queue JSON now migrates to AES-GCM using a per-install
Keychain/Keystore-held key on both native clients (build/unit-test verified
2026-07-27). Remaining: exercise plaintext migration, tamper failure, and
account-transition behavior on physical shared devices.

### ◐ 65. Activate scheduled Storage erasure

The durable queue, retrying Edge worker, and 15-minute cron invocation are in
the codebase. Complete §9's secret/deploy/alert steps, exercise a test queue row
and an abandoned signed-upload intent in staging, and confirm both disappear.
Explicit anonymise/erase remains service-role-only and routed through the web
server; native controls fail closed to that trusted workflow.

### ☐ 66. Rotate exposed credentials and clean history

- [x] Rotated the App Review admin account in production Auth and updated App
  Store Connect through `asc` on 2026-07-27. The former password is present in
  63 reachable Git revisions but no longer authenticates.
- [ ] Confirm the rotated App Review credential is recorded in the team password
  manager, then clean the reachable history with coordinated fresh clones.
- [x] Rotated the production database password through the supported Management
  API on 2026-07-27, verified the production pooler, moved CI consumers to
  environment-scoped secrets, removed repository-scoped copies, and replaced
  the ignored plaintext note with a macOS Keychain reference.
- [ ] Review database/auth logs for unexpected historical use.
- Use a reviewed history-cleaning procedure and coordinate fresh clones. Never
  print either old value in an issue, PR, terminal transcript, or cleanup log.

### ☑ 67. Protect `main` and production deployments

Configured on 2026-07-27: `main` requires one CODEOWNERS approval, all six CI
jobs, current-branch review, resolved conversations and linear history, with
admin enforcement and force-push/deletion disabled. The `production-security`
environment is limited to protected branches. Updated 2026-08-17: required
reviewer is `EdmundLimBoEn` only, with `prevent_self_review` off — `waynetay`
and `winson-lebron` were listed but not active, so waiting runs sat unapproved.
Updated 2026-08-26: that required-reviewer click is the wrong gate for these
read-only jobs. Every push to `main` sat in Review deployments (Remote
security checks `#95` / `32935548239` on `5eed3d9`, plus Advisor watch).
Intended environment rules: **no required reviewers**, wait timer 0, deployment
branches still **protected branches only**, secrets still environment-scoped.
Do not weaken `main` branch protection. Complete the dashboard/API change
under §81. `.github/CODEOWNERS` remains the reviewed source of truth for
pre-merge review.

- [x] Protected the environment and `main` with the controls above.
- [x] Moved `TAVA_DB_URL`, `SUPABASE_ACCESS_TOKEN`, and
  `SUPABASE_DB_PASSWORD` into environment scope and deleted repository copies.
- [x] 2026-08-17: `.github/CODEOWNERS` matches the active reviewer
  (`@EdmundLimBoEn`). `remote-security` remains a post-merge production
  check, not a substitute for the pre-merge CI gate.
- [x] Confirmed workflow run `30239848443` remains waiting for environment
  approval and cannot read its secrets.
- [x] 2026-08-17: removed inactive required reviewers `waynetay` and
  `winson-lebron`. `EdmundLimBoEn` is the only required reviewer and can
  self-approve. Approved current-main Remote security checks (`31991761441`)
  and Advisor watch (`31987290842`); rejected 12 superseded waiting
  deployments so they would not all hit production at once.
- [ ] 2026-08-26: required reviewers still block the read-only gates. Clear
  them per §81; keep protected-branch restriction and environment-scoped
  secrets.

### ☐ 68. Deploy and verify the hardened web headers

The production site observed during the review still served the older wildcard
Supabase CSP and lacked the new header set. After deploying the reviewed build,
verify the live response contains the exact project origins and intended CSP,
HSTS, frame, referrer, permissions, and content-type protections.

### ☐ 69. Approve pseudonymised attendance retention

The legacy-named anonymisation RPC rotates identifiers and removes direct PII,
but retains session-level longitudinal attendance. In a small class this may
remain re-identifiable and must be handled as pseudonymised—not guaranteed
anonymous—data. The DPO/legal reviewer must approve that purpose and retention,
or require hard erasure when a request/outcome demands no reasonably linkable
history. Republish the notice under §7 after approval.

### ☑ 70. Apply migration 054 (defense-in-depth authz) to production — DONE (2026-07-31)

Applied exact committed `054_defense_in_depth_authz.sql` to prod
(`zgikcbsxzjgbigywxbbj`) via Supabase Management API database query, then
`NOTIFY pgrst, 'reload schema'`. Migration self-asserts and
`scripts/prod-security-check.sql` both returned success. Spot-check:
`get_study_space_roster` is SECURITY DEFINER; anon cannot EXECUTE roster or
`sync_attendance`; `service_role` cannot EXECUTE `register_device_token`.

### ☑ 71. Apply migration 055 before deploying the attendance-state cleanup — DONE (2026-08-03)

Pre-apply inventory: **7** `attendance_records` rows with `status = 'excused'`
(present 23 / late 22 / absent 5 / excused 7). Applied exact committed
`055_merge_not_here_yet.sql` to prod (`zgikcbsxzjgbigywxbbj`) via
`supabase db query --linked --file`, then `NOTIFY pgrst, 'reload schema'`.
Migration self-asserts and `scripts/prod-security-check.sql` (meta-commands
stripped for Management API) returned success. Spot-check: no excused rows;
status check is present/absent/late only; `clear_attendance(uuid,uuid,text)`
exists; `attendance_summary.excused_count` gone; view keeps
`security_invoker=true`. Clients that depend on the clear RPC / nullable sync
contract may now deploy.

### ☑ 72. Apply migration 056 (absence_informed) to production — DONE (2026-08-07)

Applied exact committed `056_absence_informed.sql` to prod
(`zgikcbsxzjgbigywxbbj`) via `supabase db query --linked --file` (NOTIFY is
inside the migration). Verified by query: `absence_informed` boolean column;
validated `attendance_records_absence_informed_check`; 0 violating rows;
`attendance_summary` exposes `absent_informed_count` /
`absent_uninformed_count` with `security_invoker=true`; exactly one
`mark_retrospective_attendance(uuid,uuid,text,boolean)` overload.
`scripts/prod-security-check.sql` (meta-commands stripped) returned success.
Clients that write/read the flag may ship after their platform verification.

Reverified 2026-08-11 through the linked production Management API: the Boolean
column and validated constraint remain present, the old three-argument
retrospective overload is absent, the four-argument overload plus roster/sync
shapes carry `absence_informed`, and there are 0 invalid non-absent rows. The
read-only production security gate and web-schema compatibility check passed;
the migration was not reapplied.

### ☑ 73. Apply migration 057 (reject NRIC in messages) to production — DONE (2026-08-17)

Applied the exact committed migration through `supabase db query --linked
--file` after a clean local replay, database lint, and every SQL regression
passed. Verified in production that `trg_reject_nric_messages` is enabled, the
guard remains in the `SECURITY DEFINER` `send_parent_message` body,
`attendance_summary` remains `security_invoker`, and the read-only web-schema
and production-security gates pass.

Web/native write-path checks can ship first; the database trigger is the real
control and must be applied before treating this as closed in production.

1. Replay locally: `supabase db reset --local`, then
   `psql "$TAVA_LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/message_nric_guard_test.sql`.
2. Apply the exact committed file
   `supabase/migrations/057_reject_nric_in_messages.sql` through the reviewed
   production path (`supabase db query --linked --file`). The file already
   issues `NOTIFY pgrst, 'reload schema'`.
3. Verify:

```sql
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.messages'::REGCLASS
  AND tgname = 'trg_reject_nric_messages';
-- expect one row, tgenabled O or A

SELECT POSITION('nric/fin' IN LOWER(pg_get_functiondef(
    'public.send_parent_message(uuid,text,text)'::REGPROCEDURE
))) > 0;
-- expect true
```

Pre-apply verification earlier on 2026-08-17 via the linked Management API
confirmed that `reject_nric_in_messages` and `trg_reject_nric_messages` were
absent. Remote security on `c2abd6e`
(https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/32011181939)
passed the live web-schema and `prod-security-check.sql` steps; the hosted-vs-
replay diff then failed only on this 057 function/trigger/`send_parent_message`
body. The completed application and post-apply evidence are recorded above.

### ☐ 74. Install and launch 1.1.3 on a real device

Automated gates and uploads are done. Confirm install → launch → staff sign-in
on each requested channel without using real student data in screenshots or
logs.

- Android: Firebase App Distribution `1.1.3` (`versionCode` 6), release
  `7d28nmqkbke3g` in project `tavattendance-5a80e`.
- iOS: TestFlight `1.1.3` build 8, App Store Connect build
  `256fbe33-1f2b-4525-8f5e-ae813adbe2f6`, bundle `com.tava.TAVAttendance`.
  Internal Testers is `READY_FOR_BETA_TESTING`. External group `TAVA team` was
  submitted for Beta App Review on 2026-08-17 (`WAITING_FOR_REVIEW`,
  submitted 2026-08-17T02:05:17-07:00). This is TestFlight review, not the
  public App Store 1.0 submission in §44.
- Source commit before the version bump: `c2abd6e`.

The 2026-08-17 kiosk failure came from iOS build 3 (`TAVAttendance/3` in the
live API log), whose legacy direct `sessions` insert now receives the intended
403. Install TestFlight 1.1.3 build 8 before completing this device check.

### ☑ 75. Review the refreshed Supabase advisor baseline

Completed 2026-10-29 against production advisors and
[Advisor watch #7](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/40274878700)
(46 NEW keys, 19 stale). No production SQL was applied. 059/NFC, Dependabot
#72, and `supabase config push` were not touched.

Each of the 46 NEW keys was reviewed against live grants, policies, and
function bodies:

- **5 `rls_enabled_no_policy`:** 038 service-only tables
  (`attendance_mutation_receipts`, `device_tokens`,
  `result_slip_upload_intents`, `security_principals`,
  `student_storage_cleanup_queue`). RLS on, zero policies, table privileges
  revoked from anon/authenticated. Same deny-by-default pattern as accepted
  `rate_limit_events`. Adding a client policy would undo 038; a `USING (false)`
  policy would not change access. `device_tokens` previously had
  `owner manages own`; 038 dropped it and writes go through
  `register_device_token`.
- **31 `authenticated_security_definer_function_executable`:** client RPCs
  and RLS/storage helpers. Anon `EXECUTE` is revoked. Authenticated `EXECUTE`
  is required (Data API + RLS). Spot-checked bodies: role/feature/ownership
  guards on RPCs; `auth.uid()`-scoped booleans on helpers, including
  `is_superadmin()` (web `rpc('is_superadmin')` and feature-flag RLS).
  `apply_attendance_clear` / `attendance_mutation_is_replay` are internal
  helpers that still self-guard; hiding them from PostgREST would be a later
  grant-tightening migration, not a current authorization hole.
- **8 `unindexed_foreign_keys`:** INFO, same class as already accepted
  provenance FKs. Not a security boundary.
- **2 `unused_index`:** `idx_app_events_type_occurred_at` and
  `idx_result_slips_student_uploaded` support planned queries; production
  volume is still small. Do not drop.

19 stale keys were pruned (parent RLS init-plan policies that 038 removed,
PDPA RPCs no longer executable by `authenticated`, and FKs now covered by
035 indexes). Baseline is `scripts/advisor-accepted.json` generated
2026-10-29 (110 keys). Offline `node scripts/advisor-watch.mjs` against that
set exits 0.

Residual: leaked-password protection still needs a paid plan (§4). Optional
later work, not a watch regression: revoke authenticated `EXECUTE` on
`apply_attendance_clear` / `attendance_mutation_is_replay` (would also
change `prod-security-check.sql`). Expected 059 NFC schema drift is unchanged.

### ☑ 76. Apply atomic offline attendance protection to production

Completed 2026-09-05 using the exact committed
`supabase/migrations/060_atomic_offline_attendance_cas.sql` from `f574c62`.
Migration 060 includes and supersedes the 058 sync change. Do not apply 058
after 060 because it would restore the check/write race.

The local replay, seven SQL suites, and four authenticated concurrency cases
passed before application. Production `prod-security-check.sql` assertions
passed afterward through the linked Management API. Direct queries confirmed
atomic sync/clear definitions and `attendance_summary.security_invoker=true`.
The production NFC schema remains absent; §77 is unchanged.

Matching native clients still need installation and device QA. Legacy clients
that omit `observed_marked_at` retain their old behavior. Full production drift
and web deployment remain blocked by the held NFC RPCs; see §82.

### ☐ 77. Do not apply migration 059 (NFC arrival station) to production yet

The Linux arrival station, `nfc_tag_bindings`, `arrival_station` role, and
`arrival_station_tap` RPC are in source only. Flag `nfc_sign_in` is seeded
FALSE. Do **not** `supabase db push`, `supabase db reset`, or apply
`059_nfc_arrival_station.sql` against production until the 2026 loop has
evidence and this item is explicitly authorized.

After that authorization, apply 061 immediately after 059 and before any NFC
use: 059 defines the old nullable station-role predicate. Reapplying 061 is
safe; keep `nfc_sign_in` OFF and run the role and security regressions.

Local replay only: `supabase db reset --local`, lint, then every
`supabase/tests/*.sql` (including `nfc_arrival_station_test.sql`).

### ☐ 78. Provision the arrival-station Auth user (after 059 is authorized)

Dashboard: create a dedicated Auth user (not an invite as admin/tutor/parent).
As superadmin SQL, set `profiles.role = 'arrival_station'`. Store the password
only on the box (`/etc/tava-station/env`). Never put the service-role key on
the appliance. Do not use this account on an iPhone, iPad, or Android phone.

### ☐ 79. Buy and image the arrival box

Raspberry Pi 4/5 **or** an Orange Pi / Armbian clone, plus a USB CCID reader
(ACR122U or similar) and NTAG213/NTAG215 cards — not MIFARE Classic. Follow
`station/README.md`. Keep the iPad kiosk as the named-grid override.

### ☐ 80. Do not flip `nfc_sign_in` in production

Even after 059 is applied, leave the flag OFF until pairing UI, the physical
box, paper fallback, and a staff drill are verified at the centre. Flipping
the flag is a separate human-verified operation.

### ☐ 81. Let production-security gates run on `main` without Review deployments

Git cannot store GitHub environment protection rules. Measured on 2026-08-26
against `https://api.github.com/repos/thegoodcompany-sst/TAVAttendance/environments/production-security`:

- Required reviewers: `EdmundLimBoEn` (this is the wait)
- Wait timer: none (`wait_timer` 0)
- Prevent self-review: off at environment level
- Deployment branches: protected branches only
- Secrets (keep here; do not copy to repository secrets): `TAVA_DB_URL`,
  `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`

`Remote security checks` and `Advisor watch` already restrict jobs with
`if: github.ref == 'refs/heads/main'` and do not run on pull requests. The
environment is only for secret scoping plus the protected-branch restriction.
A required reviewer still queues every `main` run for a human "Review
deployments" click. Waiting is not a hang: after approval, Remote security
finishes in about 2–3 minutes (run `31991761441`). The pile-up is missing
`concurrency` plus the reviewer click on every push.

Stuck examples:

- Remote security checks `#95` (`32935548239`) on `5eed3d9` — Waiting
- Advisor watch is schedule-only (Monday 09:00 SGT), not a push check. `#6`
  (`32682486677`) is Waiting on old SHA `8865624`. `#5` failed *after*
  approval: `advisor-watch.mjs` exit 1 (new findings vs
  `scripts/advisor-accepted.json`) and the drift job also failed. `#2` hit
  GitHub's 30-day environment-wait timeout.

Latest CI on `main` (`CI` `#283`, `5eed3d9`) already passed. Do not touch
Android/gitleaks for this gate.

Do this once in the GitHub UI (Settings → Environments → `production-security`):

1. Required reviewers: remove `EdmundLimBoEn` and leave the list empty.
   Save. Do not add a wait timer.
2. Leave Deployment branches on **Protected branches**. Do not switch to
   all branches. Do not weaken `main` branch protection.
3. Leave the three secrets on this environment. Do not recreate them as
   repository secrets.
4. Existing Waiting runs do not start when the rule is removed, and they
   were queued without a `concurrency` group, so they will not cancel
   themselves. Reject or cancel superseded waiting deployments. Workflow
   `concurrency` only helps *later* superseded runs.
5. After the wait is gone, a Remote security run on current `main` may
   still fail because migrations 058 and 059 are in the repo and not in
   production (`HUMANS.md` §76 / §77). That is schema drift, not the wait
   bug. Do not block clearing reviewers on that failure, and do not apply
   059 here.

After this, a new push to `main` should start Remote security without a
Review deployments click. The next Monday schedule (or a `main`-only
dispatch) starts Advisor watch the same way.

Equivalent API (do not omit `deployment_branch_policy`, or every branch
could receive the secrets):

```bash
gh api --method PUT \
  repos/thegoodcompany-sst/TAVAttendance/environments/production-security \
  --input - <<'EOF'
{
  "wait_timer": 0,
  "prevent_self_review": false,
  "reviewers": [],
  "deployment_branch_policy": {
    "protected_branches": true,
    "custom_branch_policies": false
  }
}
EOF
```

Confirm: `protection_rules` has no `required_reviewers` entry;
`deployment_branch_policy.protected_branches` is still true; a new `main`
run of Remote security checks reaches `in_progress` without pending
deployments. Do not approve historical CI `#281`/`#282`. Do not treat a
later Remote security failure on unapplied 058/059 as this wait bug. Do
not treat Advisor watch `#5`/`#6`/`#2` as a hang.

### ☐ 82. Release the September reliability and export fixes

Source fixes are in migration 060 and the matching native/web clients. Local
verification on 2026-09-05 passed the complete migration replay through 060,
schema lint, seven SQL suites, security assertions, and four real concurrent
write cases. The old 058 body reproduced the stale overwrite. Web passed
56 tests, audit, lint, and production build. Android passed 89 tests, lint,
and debug build. iOS passed 76 tests, with one queue-Keychain integration test
skipped after an explicit missing-entitlement probe under unsigned testing.
An earlier simulator attempt failed with `Mach error -308 - (ipc/mig) server
died`; booting the simulator and rerunning completed successfully.
Browser component QA used synthetic data and a stubbed write
boundary; it did not create students in production.

Initial read-only production checks on 2026-09-05 found neither the
observed-state CAS nor `apply_attendance_clear`; `nfc_tag_bindings` was also
absent. After local verification and commit, migration 060 was applied from
`f574c62` through `supabase db query --linked --file`. The post-apply production
assertions passed, atomic sync/clear definitions were present, and
`attendance_summary` retained `security_invoker=true`. No NFC migration or web
deployment was performed.

[CI for the implementation](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/33937596925)
passed all seven jobs, including both native platforms and the new database
concurrency checks. The read-only
[production gate](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/33937596865)
was rerun after application and failed only at the web schema-reference step
for the held `pair_nfc_chip`, `revoke_nfc_chip_for_student`, and
`get_student_nfc_binding` functions.

[Advisor watch](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/33937864739)
reported 46 findings outside the accepted baseline, with 19 stale baseline
entries. Categories were five RLS-without-policy notices, 31 authenticated
SECURITY DEFINER warnings, eight unindexed foreign keys, and two unused indexes.
The new `apply_attendance_clear` warning covers an intentionally callable helper
that retains actor, role, scope, enrollment, and session-window guards. The
baseline was not changed in that apply. The 2026-10-29 review in §75 accepted
this key with the other 038/060 advisor findings.

- [x] Apply migration 060 and verify its production definitions and security
  assertions. Do not reapply 058 afterward.
- [ ] Resolve the explicit 059 hold in §77 before expecting a clean full-schema
  drift gate or deploying current `main`. Do not bypass that gate or enable
  `nfc_sign_in` to ship these fixes.
- [ ] Install matching native builds and run the synthetic online/offline,
  competing-device, clear, multi-session, and rejection checks in
  `docs/KIOSK_ATTENDANCE.md`. Full authenticated device QA was skipped here.
- [ ] Exercise authenticated CSV import and ZIP export in the release
  environment. Partial imports require resubmitting only corrected skipped
  rows. Exports use stable pagination but not a cross-table transaction.

A separate final reviewer hit its usage limit before returning a verdict.
The primary agent reviewed the diff; independent review was not completed.


### ☐ 83. Complete authenticated iPhone Duo release QA

2026-09-20: Xcode 27.1 beta and the iOS 27.1 Duo runtime are installed.
Signed-out Duo layout tests passed (3/3); iPhone 17 unit regressions passed
(76 passed, one skipped). See `docs/IPHONE_DUO_QA.md` for completed manual
checks, exact runtime, and remaining state coverage.

- [ ] Provide a signed-in **TAVA iPhone Duo** session or a documented secure
  local test-account setup. The maintainer currently has no direct Mac access.
  Identify the account role and disposable fixtures; keep credentials out of
  chat and source.
- [ ] Supply test access for remaining admin/tutor/parent roles and complete
  their applicable matrix cells, including synthetic mutation/replay checks.
- [ ] Verify QR capture and device authentication on physical hardware before
  claiming those flows are Duo-ready. Preserve the release holds in §82.

### ☐ 84. Close release verification gaps after the missing-profile RPC patch

2026-10-12: migration 061 was applied from exact commit `d1fa28a` through
`supabase db query --linked --file`. The three deployed role helpers now return
false for absent profiles; class punctuality requires a current tutor role;
analytics ingestion rejects a missing role. NFC remains absent under §77.

Before the patch, local authenticated subjects without profiles could read an
existing session and class totals. A still-existing Auth account with a removed
profile could also insert an analytics event. The new regression rejects these
paths, including retained tutor assignments/parent links and both JWT subject
representations, while retaining valid admin/tutor/parent/station behavior.

Clean replay through 061, database lint, all eight SQL suites, production
security assertions against local replay, and all four attendance concurrency
cases passed. Rollback/reapply and the absent-NFC migration branch passed.
The independent reviewer identified the direct analytics NULL check; it was
reproduced and corrected in the final candidate. No client code changed; no
production user data or feature flags were changed for validation.

Post-apply production security assertions passed through the Management API.
All five changed live function definitions match the verified local definitions.
`attendance_summary` retains `security_invoker=true`; the station helper and
NFC table remain absent. Full release verification is still blocked:

- [ ] Resolve the §77 NFC hold only through its existing authorization process.
  [Remote security checks](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/38217009811)
  failed: `Schema check FAILED — deploying this would 400 against prod:`,
  naming missing `pair_nfc_chip`, `revoke_nfc_chip_for_student`, and
  `get_student_nfc_binding`. The later structural comparison was skipped.
  Reapply 061 immediately after any future authorized 059 deployment.
- [x] Complete the human advisor review in §75. 2026-10-29 re-baselined the
  46 NEW keys from
  [Advisor watch #7](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/40274878700)
  after reviewing live grants/policies/function bodies. 19 stale keys were
  pruned. No production SQL, 059/NFC, or Dependabot #72 changes.
- [ ] Authorize a separate web dependency update. The
  [web audit](https://github.com/thegoodcompany-sst/TAVAttendance/actions/runs/38217009715/job/114703990393)
  failed with `4 vulnerabilities (4 high)`: `source-map-js`
  (GHSA-68fv-2mgg-jv7q), `braces` (GHSA-vfj7-8cjw-p6xm), `next`
  (GHSA-cjq9-62q9-8jv4), and `sharp` (GHSA-wq5f-xc86-pv6w).
  Web tests, lint, and build were skipped after that audit failure.

### ☐ 85. Install the demo kiosk unlock fix before the presentation

2026-10-19: the iOS demo kiosk now opens its keypad on a normal tap and accepts
any four digits. Demo credentials, lock state and counters are separate from
the real kiosk. Unit verification on iPhone Duo passed (85 passed, one skipped);
the UI regression passed with cancel, `0853`, relock and `9876`.

- [ ] Build/install the updated iOS app on the presentation device, sign in as
  `demo@thegoodcompanysg.dev`, open Sign-In, tap the lock and enter `0853`.
  Confirm ADMIN appears, then relock through Kiosk Settings and repeat with
  another four-digit PIN. Physical-device QA and TestFlight upload were not
  performed as part of this source fix.

### ☐ 86. Verify native offline batch recovery on devices

2026-10-23: Finding 3 client fix adds bounded requests and retained quarantine.
Native checks could not run in the Linux task container: Xcode and Java are
unavailable. Before shipping, run the canonical iOS and Android test/build
commands and the offline batch recovery QA in `docs/KIOSK_ATTENDANCE.md`.
No deployment or production change was performed.

Review follow-up: also verify successful online corrections and clears remove
quarantined overrides after reopening the roster; failed requests retain them.
Native tests/builds and device QA remain unverified in this container.

### ☐ 87. Verify attendance/session closure locking locally

2026-10-23: migration 062 adds session locks to attendance eligibility checks.
This container lacks Supabase CLI, Docker, and PostgreSQL, so database replay,
SQL regressions, and real concurrency execution remain unverified. No remote
database was contacted and no migration was deployed.

- [ ] On a disposable local Supabase database, replay migrations, run the SQL
  suite and both Python concurrency tests under `supabase/tests/`. Demonstrate
  that `attendance_session_lock_test.py` fails before 062 and passes after it;
  verify rollback/reapply of 062 locally.
- [ ] Run the attendance/session closure flow with two staff clients, confirming
  that a mark or clear waiting behind closure is rejected and the row preserved.


### ☐ 88. Verify iOS replay session binding on a Mac

2026-10-25: the account-switch replay fix includes paused-transport and drain
cancellation regressions. This Linux environment has neither Xcode nor Swift;
the canonical test command failed with `xcodebuild: command not found`.
Native build/typecheck, XCTest execution and device QA remain unverified.

- [ ] Run the canonical iOS test command in `AGENTS.md`, including the replay
  regressions in `AttendanceLogicTests`, then perform the iOS replay identity
  and account-switch QA in `docs/KIOSK_ATTENDANCE.md` before shipping.


### ☐ 89. Verify the gated iOS teacher-prompt flow before any pilot

2026-11-15: the real iOS app now links the existing Foundation router and consumes
v2 RPCs behind `TEACHER_PROMPTS_V2_ENABLED=NO` plus the shared workflow/push flags.
Linux package tests passed 42/42, Python/Bun fixtures 69/69 and 47/47. Fourteen app
domain tests passed in a temporary Linux harness with Apple/Supabase adapters stubbed;
this is not a simulator build. No remote services, Apple push, secrets, deployment,
cutover or production state verification was performed.

Pass 2: supplied pass-1 CI passed 107 native unit tests, but the screenshot hierarchy
showed a route-storage error before navigation. Demo routing now rebuilds with memory
storage on demo entry; light/dark cases independently request all six screenshots.
The atomic all-present submit now matches contract 1.1; adjusted submission retains
receipt revisions and exact retry requests. Local checks: 42 package, 69 Python, 47 Bun,
20 stubbed app-domain tests, Swift parse and gitleaks pass. Native pass-2 unit/UI tests
are still unrun on this Linux host. No commit, push, remote API/DB, real push or deploy.

Pass 3: supplied pass-2 macos-15 CI passed 113 native unit tests (20 teacher-prompt
tests) and Secrets. Optional screenshots reached light 01–04 and dark 01–05:
light's snoozed List row was offscreen; dark's submitted identifier matched both
the checkmark Image and its text, with `firstMatch` selecting the image. Outcomes
and errors now use a pinned top banner with text identifiers and VoiceOver
announcements. Unsaved review/notes and pending writes disable swipe dismissal;
Back to lessons remains available. Two new regressions cover draft protection.
Local package/fixture/parse checks pass, plus 22 app-domain tests in the temporary
Linux harness (Apple/Supabase adapters stubbed). This does not verify native UI.
No new copy, commit, push, remote API/DB, real push or deploy.

- [ ] Supervisor: commit/push the reviewed changes; inspect the macos-15 iOS build
  and XCTest results, then optional `ios-screenshots` artifacts (six states × two
  themes). Run Dynamic Type/VoiceOver, iPad, foreground/background/privacy-lock,
  stale/network/expired-session and account-switch flows on the actual SDK/device.
- [ ] Convex client QA: use the updated dev profile projection, a Debug build with
  `CONVEX_URL`, and two activated fixture staff accounts. Verify cold launch,
  refresh, a lesson write, runtime flag removal, original-owner opt-out, sign-out
  and account switching on iOS. Repeat legacy Supabase sign-in with the build
  master OFF. Use the separately provisioned device build for real APNs.
- [ ] Pass-3 UI QA: in both themes scroll away from the top, confirm snooze and
  submit, and verify each outcome is visible immediately and announced by VoiceOver.
  Trigger an offline error from a lower row and verify its message/retry stays visible.
  Verify large Dynamic Type does not clip the banner, downward drags retain unsaved
  review/notes, and Back to lessons still exits. The screenshot job must retain
  captures 01–06 for each theme; pass-3 native unit/UI tests remain unrun on Linux.
- [ ] Verify the quick demo on a DEV-connected iPhone with reminders enabled. Start it from My lessons, compare both arrivals with the displayed times, and open attendance from the second notification. Check the light/dark offline screenshots for the button and confirmation.
- [ ] Obtain Edmund's approval for all native stand-in copy in
  `docs/teacher-prompts/strings.md`; test All present → optional adjustments →
  Confirm and submit with staff (atomic RPC without adjustments, individual marks
  then submit with adjustments). Submission is review, never dismissal.
- [ ] Keep Release/TestFlight master NO until a separate pilot is approved. Verify
  fresh v2 backend compatibility, identities, active teacher/admin profiles and OFF
  runtime flags through the cutover/security runbooks before dependent rollout.
  Current production classes/kiosk/parent/station parity is not supplied by this flow.
- [ ] Paid-team capability TODO (also §38): add signed `aps-environment` only when
  provisioning supports Push Notifications. Set `TEACHER_PROMPTS_APNS_ENVIRONMENT`
  to that exact signed value (`development` or `production`); empty fails closed.
  Exercise permission deny/allow/settings, token rotation, opt-out/sign-out/re-opt-in,
  failed bounded revocation, app termination and both APNs environments. Real push
  requires both runtime flags plus teacher/admin active role and explicit opt-in.
- [ ] Associated Domains TODO: approve the HTTPS host, add it to
  `TEACHER_PROMPTS_APPROVED_HOSTS`, configure signed Associated Domains and host AASA.
  Test both URL forms while signed out, cold-launched, locked and on the wrong account.
  No fixture host is approved for real traffic.
- [ ] Test multiple devices, delivered-notification removal and foreground badge/backlog
  refresh after submit. In-flight provider requests can still arrive. Push failure
  must leave My lessons usable. Follow the full QA/handoff notes in
  `docs/teacher-prompts/ios/README.md` and the existing cutover gates.
