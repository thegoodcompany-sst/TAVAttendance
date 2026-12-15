# TAVAttendance bible: pattern walk-through (offline copy)

Online version: https://cursor.com/canvas/store-9c87b970-826e-4f3c-85e0-52f2f667c64d/bc8b7bfa-246e-4c40-a66c-847234324159

Reviewed main at 62bdcea against the 12 Dec Astra baseline (web 35d30f44, iOS 4b053491). For each item, fill in **Decision** with keep, kill, or change plus how. Skipped items stay undecided. Nothing here is a rule yet, and screenshots are only on the online page.

## Baseline and method

## Counts and worst five

## Web: design tokens

Source: web/app/globals.css (268 lines), app/layout.tsx. Tailwind v4 theme, DM Sans, lucide-react icons.

### T1 · Colour palette
- **Slop level:** Minor
- **Pattern:** Brand blue `#214ecc` on a cool blue-tinted page (`#f4f7fc`), white panels, ink `#182a46`, muted `#53637b`, border `#dfe6f1`, destructive `#b4233e`, plus a second accent, marigold `#ffc453`. Defined once in the `@theme inline` block, `web/app/globals.css:3-20`.
- **Vs 12 Dec:** Matches 12 Dec. globals.css has not changed since 35d30f44.
- **Slop flags:** Two accents (blue and marigold) and a blue-tinted page rather than near-black. Marigold only ever means Late: `components/dashboard/register.tsx:7`, `attendance-chart.tsx:34,48`, `components/mobile/roster-client.tsx:14`. Hex literals that bypass the tokens: `#384c68` in `components/dashboard/sidebar.tsx:78`, `#cbd6e6` and `#163fae` in `globals.css:138,159`, `#d0e9fa` in `components/auth/shell.tsx:19`, `#6b778d` placeholder in `globals.css`.
- **Decision:** 

### T2 · Status colours (present, late, absent)
- **Slop level:** Real slop
- **Pattern:** Tailwind palette classes: emerald for on time, amber for late, rose for absent. The canonical definition is `statusColor()` in `web/lib/status.ts`, used by `StatusBadge`.
- **Vs 12 Dec:** Matches 12 Dec (no change to lib/status.ts).
- **Slop flags:** No single source of truth: 21 files use `emerald-`, `amber-` or `rose-` classes directly (emerald 33 uses, amber 30, rose 24). Examples: `components/mobile/roster-client.tsx:14-15`, `components/mobile/roll-call.tsx:48-49`, `components/dashboard/kpi-tile.tsx:15-16`, `app/(admin)/analytics/analytics-client.tsx:20-21`, `app/(admin)/students/[id]/page.tsx:21`, `app/(admin)/students/[id]/nfc-panel.tsx:87`, `pdpa-panel.tsx:102,119,126`, `app/(admin)/activity/activity-client.tsx:10`, `app/(admin)/users/page.tsx:17`. Late is amber in badges and marigold in charts, so two different Lates. Amber reads orange and rose is red; decide whether status keeps colour at all.
- **Decision:** 

### T3 · Typography and headings
- **Slop level:** Minor
- **Pattern:** DM Sans only (`app/layout.tsx`). Body is `text-sm` (146 uses), `text-xs` 35, `text-base` 9, plus 9 arbitrary `text-[…rem]` sizes. Page titles come from `PageHeader` (65 uses), section titles from `.section-title` (36 `h2`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** `h1` is styled 7 different ways: `PageHeader` (`components/dashboard/page-header.tsx:12`) plus six one-offs: `components/auth/shell.tsx:28`, `app/privacy/page.tsx:20`, `app/not-found.tsx:9`, `components/page-error.tsx:22`, `app/(admin)/students/[id]/page.tsx:52`, `app/mobile/students/[id]/page.tsx:34`. `font-display` is a dead alias for DM Sans (`globals.css:5`) but is still on 7 elements. No uppercase labels or letterspaced eyebrows found.
- **Decision:** 

### T4 · Radius, shadow, spacing
- **Slop level:** Minor
- **Pattern:** `.panel` cards with `shadow-card`, `.page-stack` vertical rhythm, Tailwind spacing scale. Only 5 shadow classes in use (`shadow-card`, `shadow-card-lg`, `shadow-xs`, `shadow-none`, `shadow-xl`). No glows or gradients (one fade mask in `register.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Radius is not a token. The runtime scan across 34 pages found 3, 4, 6, 8, 10, 12 and 16 px plus pills; `rounded-xl` boxes sit inside panels. `shadow-xl` appears once, on the mobile nav drawer (`components/dashboard/sidebar.tsx`). No spacing tokens beyond `.page-stack`.
- **Decision:** 

## Web: shared components

Classes in globals.css (`.panel`, `.btn`, `.field`, `.data-table`, `.notice`, `.empty-state`) and shared files under web/components.

### C1 · Panels (.panel, .panel-head, .panel-body)
- **Slop level:** Minor
- **Pattern:** White bordered panel with an optional header row and body, the unit of almost every admin page (`globals.css:88-98`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** A TypeScript AST scan found no panel inside a panel. There are bordered or tinted boxes inside panels, which read as cards on cards: `app/(admin)/users/manage-children.tsx:64`, role option cards in `app/(admin)/users/invite-form.tsx:76`, the At submission / Requested block in `app/(admin)/corrections/correction-row.tsx`, the consent box in `app/(admin)/students/import/form.tsx`.
- **Decision:** 

### C2 · Buttons (.btn primary, secondary, danger, ghost)
- **Slop level:** Clean
- **Pattern:** Four variants, focus ring from the ring token (`globals.css:124-150`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Only the `#cbd6e6` and `#163fae` hex literals in globals.css. `btn-danger` is red, used for genuine destructive actions only.
- **Decision:** 

### C3 · Forms, fields and notices
- **Slop level:** Minor
- **Pattern:** `.field`, `.field-label`, `aria-invalid` styling, and `.notice` with error, success and warning variants (`globals.css:104-220`). Server-action errors surface through `useActionFeedback`.
- **Vs 12 Dec:** Drifted. The import result notice was rebuilt after 12 Dec (`app/(admin)/students/import/form.tsx`, +83 lines). Other forms unchanged.
- **Slop flags:** `notice-warning` and the NRIC/FIN warning on the import page are amber (orange-leaning). Native date and time inputs render browser-default on mobile (see M5).
- **Decision:** 

### C4 · Admin shell and sidebar
- **Slop level:** Minor
- **Pattern:** Left sidebar in four groups (Attendance, Students & families, Centre, Administration), 16 destinations gated by role and flags, a mobile slide-over drawer, an account block and Sign out (`components/dashboard/sidebar.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** The drawer carries its own open/close logic and `shadow-xl` instead of the shared dialog. Two sidebar links (Sign-in board, Classes) leave the admin shell for the tutor mobile shell. An amber Demo chip sits in the account block (`components/demo/demo-badge.tsx:25`).
- **Decision:** 

### C5 · Tutor mobile shell
- **Slop level:** Minor
- **Pattern:** Own layout and bottom tab bar (Classes, Students, Sign in), a header with account line, Sign out, and a Demo / Reset demo row (`app/mobile/layout.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** The header is a typed `TAVA Roll call` wordmark while login and admin show the logo image. Same data as the admin pages, different shell and components (see D5).
- **Decision:** 

### C6 · Tables and lists
- **Slop level:** Minor
- **Pattern:** `.data-table` for dense admin data; tappable row lists with chevron on mobile and in Overview.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** The Analytics student table makes that page 2,204 px tall at 1440. Status badges repeat per row (21 identical Not here yet badges on Overview). Not stress-tested with large data.
- **Decision:** 

### C7 · Dialogs and drawers
- **Slop level:** Real slop
- **Pattern:** Native `<dialog>` wrapper `components/action-dialog.tsx`, used for confirmations.
- **Vs 12 Dec:** Drifted slightly: `users/remove-button.tsx` was simplified after 12 Dec.
- **Slop flags:** Three separate implementations of one idea: `components/action-dialog.tsx`, the drawer in `components/dashboard/sidebar.tsx`, and the confirm flow in `app/(admin)/users/remove-button.tsx`. The Demo reset in `components/demo/demo-badge.tsx` has its own inline confirm.
- **Decision:** 

### C8 · Empty, loading and error states
- **Slop level:** Minor
- **Pattern:** `.empty-state` (41 uses), `.skeleton`, error boundaries (`app/error.tsx`, `app/(admin)/error.tsx`, `app/mobile/error.tsx`, `app/parent/error.tsx`), not-found pages, `components/page-error.tsx`.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Only one route has a `loading.tsx` (`app/(admin)/users/loading.tsx`). Placeholder-sounding copy: `app/parent/page.tsx:16` renders Parent portal coming soon when `getParentHome()` returns null. Error and empty copy is Edmund's to rewrite.
- **Decision:** 

### C9 · Charts and KPI tiles
- **Slop level:** Minor
- **Pattern:** Hand-built div bars with no chart library: `components/dashboard/register.tsx` (segmented progress), `attendance-chart.tsx` (stacked 14-day bars), `kpi-tile.tsx`, `app/(admin)/analytics/analytics-client.tsx`.
- **Vs 12 Dec:** Code drift only. `RecentAttendance` now takes props instead of fetching (`attendance-chart.tsx`).
- **Slop flags:** Each re-declares the status colours (T2). `register.tsx` uses a CSS mask gradient as a fade edge.
- **Decision:** 

### C10 · Avatars, badges and chips
- **Slop level:** Real slop
- **Pattern:** `Avatar` renders initials on one of five name-hashed tints (`components/dashboard/avatar.tsx:3-9`); `StatusBadge` (`components/status-badge.tsx`); Demo chip.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Five pastel tints (blue, violet, emerald, amber, rose) make the Overview and Students lists read as confetti, against one quiet accent. The tint palette is yet another place with rose, amber and emerald (T2). Demo chip is amber.
- **Decision:** 

## Web: admin pages (desktop)

Fresh screenshots from a local production build in demo mode (no prod, placeholder Supabase URL), 1440 px, 14 Dec 2026.

### A1 · Login and auth shell
- **Slop level:** Minor
- **Pattern:** Split layout with logo, Welcome back form (email, password, Sign in), Try the demo, privacy link, hero art on desktop (`components/auth/shell.tsx`). Also set-password and auth/confirm.
- **Vs 12 Dec:** Matches 12 Dec (compare finalLogin QA shots).
- **Slop flags:** `bg-[#d0e9fa]` hero (`shell.tsx:19`), custom `h1` class (`shell.tsx:28`). A Try the demo link sits on the login page; decide if that stays.
- **Decision:** 

### A2 · Today
- **Slop level:** Minor
- **Pattern:** Header with Refresh and Open sign-in board; Student arrivals panel (24-cell progress bar plus On time, Late, Absent, Not here yet counts); Today's classes list with per-class progress; Recent attendance stacked bars.
- **Vs 12 Dec:** Code drift only. `app/(admin)/page.tsx` now loads everything through `getStaffDashboard()`; visuals unchanged.
- **Slop flags:** Legend dots use emerald, marigold, rose (T2).
- **Decision:** 

### A3 · Overview
- **Slop level:** Minor
- **Pattern:** Searchable list of every student expected today, filter chips (All, On time, Late, Absent, Not here yet), status badge and marked time per row.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Tinted initial avatars (C10). 21 identical outlined Not here yet badges add noise. The row list is `app/(admin)/overview/roster.tsx`, doing the same job as the mobile roster lists (D5).
- **Decision:** 

### A4 · Students list
- **Slop level:** Minor
- **Pattern:** Search and year filter, Add student, Import CSV and QR codes buttons, table of name, school, year and grades with a chevron per row (`app/(admin)/students/directory.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Tinted avatars again. Twin of `components/mobile/student-list.tsx` (D5).
- **Decision:** 

### A5 · Student detail
- **Slop level:** Minor
- **Pattern:** Header with avatar, school, grades; Attendance by class table; Recent records; side column with Arrival card (NFC pairing) and Privacy & consent (Granted badge, Withdraw, Export, Pseudonymise, Erase).
- **Vs 12 Dec:** Matches 12 Dec (`pdpa-panel.tsx` lost one line, no visual change).
- **Slop flags:** Status colours inline in `app/(admin)/students/[id]/page.tsx:21`, `nfc-panel.tsx:87`, `pdpa-panel.tsx:102,119,126`. Erase is red, which is genuine.
- **Decision:** 

### A6 · Add student and QR codes
- **Slop level:** Clean
- **Pattern:** Single-panel form (name, DOB, year, school, notes, parent consent); QR codes is a printable sheet.
- **Vs 12 Dec:** Code drift only (`students/new/form.tsx` +5 lines).
- **Slop flags:** None found beyond the shared form notes in C3.
- **Decision:** 

### A7 · Bulk import
- **Slop level:** Minor
- **Pattern:** CSV column order hint, rows textarea, warning line, consent checkbox, Import students.
- **Vs 12 Dec:** Drifted. Result notice rebuilt after 12 Dec: summary, scrollable skipped-rows list, View student list and Start another import buttons (`students/import/form.tsx`, +83 lines). The screenshot shows the empty state, not the new result notice.
- **Slop flags:** Orange warning text, and the consent checkbox sits in a tinted box inside the panel. Result notice is `notice-warning` (amber).
- **Decision:** 

### A8 · Messages
- **Slop level:** Clean
- **Pattern:** Parent conversations list with unread badge; thread page per student.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** None found. The thread page was screenshotted but is not embedded (20-image cap).
- **Decision:** 

### A9 · Analytics
- **Slop level:** Minor
- **Pattern:** KPI strip, weekly attendance line, attendance by class bars, biggest drop, then a per-student table (`app/(admin)/analytics/analytics-client.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Status colours inline (`analytics-client.tsx:20-21`). The student table runs to 2,204 px. The page is the densest in the app and the least like the others.
- **Decision:** 

### A10 · Activity
- **Slop level:** Clean
- **Pattern:** Two panels, Record changes and App events, each with filter selects and a table with Created badges.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Green badge colours inline (`activity-client.tsx:10`). The App events panel shows a No matching app events line when analytics is off.
- **Decision:** 

### A11 · Awards
- **Slop level:** Minor
- **Pattern:** Month select, two ranked lists (Perfect attendance, Punctuality), a Give award button on every row, Awards for this month.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** A Give award button on every row of both lists. Hidden behind the `awards` feature flag in the sidebar.
- **Decision:** 

### A12 · Correction requests
- **Slop level:** Real slop
- **Pattern:** List of PDPA correction requests; each has the student, a submitted date, an At submission / Requested comparison, Reject and Apply change.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** The comparison is a tinted box inside the request panel (`correction-row.tsx`), a card on a card.
- **Decision:** 

### A13 · Users and invites
- **Slop level:** Real slop
- **Pattern:** Accounts list with role badges, Remove button, and for parents a Manage children block; right-hand Invite user panel with role option cards.
- **Vs 12 Dec:** Code drift only (`remove-button.tsx` now just runs the action).
- **Slop flags:** Two cards on cards: the Manage children box inside each parent row (`manage-children.tsx:64`) and the Tutor / Parent option cards in the invite panel (`invite-form.tsx:76`). Role badge colours at `users/page.tsx:17`.
- **Decision:** 

### A14 · Result slips
- **Slop level:** Clean
- **Pattern:** Pending review and Acknowledged lists with score and an Acknowledge button.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** None found.
- **Decision:** 

### A15 · Superadmin: App health, Feature flags, Data wipe
- **Slop level:** Not checked
- **Pattern:** Three pages visible to superadmins only: health checks, feature flags, a danger-zone data wipe.
- **Vs 12 Dec:** No UI commits touch them since 12 Dec.
- **Slop flags:** The demo admin gets a 404 on all three, so there is no fresh screenshot; the image is the 12 Dec QA shots (health, flags, wipe). Red on the wipe page is genuine.
- **Decision:** 

### A16 · Privacy notice, set password, confirm
- **Slop level:** Not checked
- **Pattern:** Public pages: Data Protection Notice (`app/privacy/page.tsx`), set-password, auth/confirm.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Own `h1` styling (T3). The privacy page was screenshotted but not embedded.
- **Decision:** 

## Web: tutor mobile

Routes under app/mobile, shown at 390 px. These are first-screen crops of fresh captures; the fixed bottom bar appears at the foot of each.

### M1 · Classes list
- **Slop level:** Clean
- **Pattern:** Your classes: a day chip with time, class name, level and chevron per row; Add class button (`app/mobile/classes/page.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** One leftover `font-display` class on the row title (`classes/page.tsx:43`).
- **Decision:** 

### M2 · Class detail and session register
- **Slop level:** Minor
- **Pattern:** Today's class card with Start today's class, Manage students and Edit class, then a Session register list with Not started / Ended states.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** The Deactivate action is a separate component that wraps another (`deactivate-class-button.tsx` around `deactivate-button.tsx`).
- **Decision:** 

### M3 · Sign-in board
- **Slop level:** Minor
- **Pattern:** Counts strip (On time, Late, Absent, Not here yet), search, per-student rows with Sign in or Change and an edit pencil (`components/mobile/sign-in-board.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Status colours inline again, counts strip coloured by status. Third list component with the same job as `roll-call` and `roster-client` (D5).
- **Decision:** 

### M4 · Roll call (session register)
- **Slop level:** Minor
- **Pattern:** Per student: name, status line, and three outlined buttons Present, Late, Absent that fill when selected (`components/mobile/roll-call.tsx`, `roster-client.tsx`).
- **Vs 12 Dec:** Code drift only. `roll-call.tsx` now memoises rows and renders in batches after 12 Dec; no visual change.
- **Slop flags:** The Late button is marigold and Absent is rose-outlined (`roster-client.tsx:14-15`, `roll-call.tsx:48-49`). These are real status marks, not errors, so they only break the red/orange rule if you want them to.
- **Decision:** 

### M5 · Students list, detail and forms
- **Slop level:** Minor
- **Pattern:** Searchable list with tinted initial avatars; detail with grade selects, Edit student and Deactivate, attendance by class, recent register; Add student and Add class forms.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Tinted avatars (C10). The Add student page in a full-page capture shows the fixed bottom bar over the form; that is a capture artefact, not verified as a real bug. Native date and time inputs render unstyled on phones.
- **Decision:** 

## Web: parent portal

Routes under app/parent. The demo admin is redirected away from /parent, so there are no fresh shots; images are 12 Dec QA shots.

### P1 · Parent home (My children)
- **Slop level:** Minor
- **Pattern:** One panel per child with avatar, year, and links to messages and results (`app/parent/page.tsx`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Placeholder copy: Parent portal coming soon (`app/parent/page.tsx:16`) when parent data is null. Empty state No children linked yet.
- **Decision:** 

### P2 · Parent messages
- **Slop level:** Not checked
- **Pattern:** Conversation per child with a message composer (`app/parent/messages/[studentId]`).
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Not re-captured; the parent actions file `app/actions/parent-portal.ts` (278 lines) is among the largest in the repo.
- **Decision:** 

### P3 · Parent results and upload
- **Slop level:** Minor
- **Pattern:** Result slips per child with an upload form (`app/parent/results/[studentId]/upload-form.tsx`, 225 lines).
- **Vs 12 Dec:** Code drift only (`upload-form.tsx` lost 3 lines).
- **Slop flags:** The upload form is a client component with a direct Supabase `.from('result-slips')` call at line 106, outside the query layers (D1). Not re-captured.
- **Decision:** 

## Web: code patterns

web/ has 179 non-test TypeScript files and 51 test files. 13.5k non-test lines.

### D1 · Data loading
- **Slop level:** Minor
- **Pattern:** Server components call query functions that use the Supabase server client. Reads live in `lib/queries/*.ts` (17 files), `lib/mobile-queries.ts` (276 lines) and `lib/parent-queries.ts` (122 lines). `lib/queries/dashboard.ts` (`getStaffDashboard`) is new since 12 Dec and folds Today's four reads into one.
- **Vs 12 Dec:** Drifted for the better: Today now loads once (commit 3963345, PR #136).
- **Slop flags:** Three read layers for the same tables. `.from('…')` calls also sit in server actions (`app/actions/mobile.ts` 9, `parent-portal.ts` 6, `messages.ts` 4), in `lib/storage-cleanup.ts`, and once in a client component (`app/parent/results/[studentId]/upload-form.tsx`). 23 pages use `force-dynamic`.
- **Decision:** 

### D2 · Mutations and action feedback
- **Slop level:** Minor
- **Pattern:** 15 server-action files in `app/actions`; client buttons call them through the `useActionFeedback` hook (21 uses), which exposes pending and error.
- **Vs 12 Dec:** Matches 12 Dec except `users/remove-button.tsx`, now `run(() => removeUser(userId))` with no manual refresh.
- **Slop flags:** Two feedback patterns coexist: `useActionFeedback` (21) and React `useActionState` (7). `router.refresh()` is still called by hand in 2 files.
- **Decision:** 

### D3 · Client and server split
- **Slop level:** Clean
- **Pattern:** Pages are server components; 50 files are `'use client'`, mostly forms, filters and the sidebar. No state library in package.json; state is local `useState` and URL.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** None found.
- **Decision:** 

### D4 · Demo emulator
- **Slop level:** Real slop
- **Pattern:** `web/lib/demo/emulator.ts` re-implements enough of the PostgREST query builder to run the whole app on-device for demo@thegoodcompanysg.dev, with `seed.ts` (343 lines) and `browser-client.ts`.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** 1,341 lines, about 10% of all non-test web code, in one file. It starts with a file-level `eslint-disable no-explicit-any` and uses `any` for the query builder (`emulator.ts:234,360,1283`; `browser-client.ts:10,12`). Every new query shape needs a matching emulator change.
- **Decision:** 

### D5 · Duplicated UI and file structure
- **Slop level:** Real slop
- **Pattern:** Folders by route (`app/(admin)`, `app/mobile`, `app/parent`) and shared components in `components/{dashboard,mobile,auth,demo}`. Files are kebab-case, components PascalCase, no semicolons, single quotes, with no outliers found.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Two parallel UI sets for the same data. Student-with-status lists exist as `app/(admin)/overview/roster.tsx`, `app/(admin)/students/directory.tsx`, `components/mobile/{sign-in-board,roster-client,roll-call,student-list,enrollment-list}.tsx` and `components/dashboard/register.tsx`, about 990 lines over 8 files. Twin components: `deactivate-button.tsx` and `deactivate-class-button.tsx` (the second wraps the first), `components/mobile/back-link.tsx` and `app/(admin)/students/back-link.tsx`.
- **Decision:** 

### D6 · Tests
- **Slop level:** Not checked
- **Pattern:** Vitest, 51 test files and about 288 cases next to the code; `scripts/browser.mjs` drives Chrome with axe for accessibility and screenshots; `scripts/eslint.test.ts`. iOS has 3 unit-test files and 1 UI-test file; CI runs web, Edge Functions, Android, iOS and Supabase lint on main.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** I did not read the tests for tautology. A grep found `expect(true)` or a trailing `toBeTruthy()` in 7 test files (`lib/demo/*.test.ts`, `app/actions/*.test.ts`); worth a look before the bible says anything about tests.
- **Decision:** 

### D7 · Type and lint hygiene, comments
- **Slop level:** Minor
- **Pattern:** TypeScript strict, ESLint, zero `@ts-ignore`.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** 12 `any` and 5 file-level `eslint-disable`: `lib/queries/pdpa.ts:1`, `lib/queries/activity-helpers.ts:1`, `lib/queries/awards.ts:1`, `lib/demo/browser-client.ts:1`, `lib/demo/emulator.ts:1`. No over-commenting: comment lines are at most about 6% of any file (`app/actions/students.ts` 20 of 318). Largest non-demo files are 332 lines or less.
- **Decision:** 

## iOS (SwiftUI)

iOS/TAVAttendance: 68 Swift files, 8,207 lines in Views. Static review only; this box has no Xcode or simulator, so there are no iOS screenshots. Deployment target is iOS 17.0 (`project.yml:27`).

### I1 · App entry and navigation
- **Slop level:** Minor
- **Pattern:** Role routing in `TAVAttendanceApp.swift` (247 lines) to `AdminTabView` and `TutorTabView`, each a native `TabView` of Classes and Students (lines 219-247); 31 `NavigationStack`s, 33 `.toolbar`s, 32 `.sheet`s, no split view.
- **Vs 12 Dec:** Drifted after 4b053491: the app file changed by 63 lines. Visuals not checked.
- **Slop flags:** Splash and loading views live in the App file with `.font(.system(size: 42/48))` (`TAVAttendanceApp.swift:146,166,199`). State models are mixed: `ObservableObject` in 5 files, `@Observable` in 2, `@EnvironmentObject` 21 uses.
- **Decision:** 

### I2 · Colour, accent and type
- **Slop level:** Clean
- **Pattern:** No custom theme. `AccentColor.colorset` is empty, so the tint is system blue; backgrounds use semantic system colours (`secondarySystemGroupedBackground`); text uses Dynamic Type styles, with only 7 fixed font sizes in the app.
- **Vs 12 Dec:** Unchanged since 12 Dec.
- **Slop flags:** Close to native iOS as asked. Decision for you: web uses brand blue `#214ecc`, iOS shows system blue; no brand colour is set anywhere on iOS.
- **Decision:** 

### I3 · Status colours
- **Slop level:** Real slop
- **Pattern:** Present green, Late orange, Absent red, Dismissed purple, shown as pills, bars and icons.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Redefined in five places: `Views/Session/RosterView.swift:700-702`, `StudentProfileView.swift:396-398`, `SessionDetailView.swift:213-215`, `Kiosk/KioskCard.swift:28-32`, `SessionListView.swift` (`.indigo` at 164 and 395). `.orange` or `.red` appear 47 times across the app, most as inline error text.
- **Decision:** 

### I4 · Roster and roll call
- **Slop level:** Real slop
- **Pattern:** `Views/Session/RosterView.swift`, 781 lines: list of students with per-student P / A / L status controls and status pills.
- **Vs 12 Dec:** Not changed since 12 Dec.
- **Slop flags:** Largest view in the app, mixing list, status mapping (`:700-710`) and actions in one file. Orange accent at `:119`.
- **Decision:** 

### I5 · Kiosk
- **Slop level:** Real slop
- **Pattern:** `Views/Kiosk` is 2,548 lines: `GlobalKioskView.swift` 701, `KioskSecurityPolicy.swift` 595, `KioskPINViews.swift` 477, `KioskCard.swift` 417. Grid of attendance cards with a custom `RoundedRectangle(16)` plus shadow background (`KioskCard.swift:119-125`), PIN pad, security policy.
- **Vs 12 Dec:** Drifted. After 4b053491 the kiosk got the most change: `KioskPINViews.swift` about 300 lines, `KioskSecurityPolicy.swift` 206, `GlobalKioskView.swift` 92 (PR #136 and commit 10313fb). Not visually checked.
- **Slop flags:** Custom cards and shadows where a grouped list or `GroupBox` would do. Orange tinted background at `GlobalKioskView.swift:367`, `.font(.system(size: 56))` PIN digits (`KioskPINViews.swift:251`). The only iOS 26 branch in the app is here: `.glass` button style behind `#available` (`KioskPINViews.swift:416-418`). A security policy sitting in the Views folder.
- **Decision:** 

### I6 · Session list and detail
- **Slop level:** Minor
- **Pattern:** `SessionListView.swift` 615 lines, `SessionDetailView.swift` 241: sessions by date with stat columns, status chips, retrospective entry.
- **Vs 12 Dec:** Drifted: SessionListView changed by 133 lines after 4b053491. Not visually checked.
- **Slop flags:** Hand-drawn `RoundedRectangle(10)` containers (`SessionListView.swift:304,334`), `.indigo` tint and chip (`:164,395-396`).
- **Decision:** 

### I7 · Admin forms and management
- **Slop level:** Minor
- **Pattern:** `Views/Admin` (2,109 lines): native `Form`, `Section`, `LabeledContent`, `Picker` for students, classes, enrolment, tutors, parent links, privacy, export, CSV import.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** No shared error row: `Text(err).foregroundStyle(.red)` is repeated in `StudentFormView.swift:79`, `EnrollmentView.swift:96`, `TutorAssignmentView.swift:101`, `ParentLinkView.swift:75`, `ClassFormView.swift:154`. Orange import warnings at `StudentImportView.swift:75`. `ExportView.swift` (249 lines) draws its export with UIKit (`UIColor`, `draw(at:)`).
- **Decision:** 

### I8 · Student profile and results
- **Slop level:** Minor
- **Pattern:** `StudentProfileView.swift` (401) and `StudentResultsView.swift` (229): stat pills, attendance bars, result slips.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Custom card `Color(.secondarySystemGroupedBackground)` in `RoundedRectangle(14)` (`StudentProfileView.swift:247`), `.system(size: 36, design: .rounded)` (`:225`), orange icon (`:142`, `StudentDetailView.swift:48`).
- **Decision:** 

### I9 · Parent views
- **Slop level:** Minor
- **Pattern:** `ParentDashboardView.swift` 245, `ParentMessagesView.swift` 162: children, messages, results.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Hand-built message bubble background `RoundedRectangle(14)` (`ParentMessagesView.swift:119`).
- **Decision:** 

### I10 · Login
- **Slop level:** Clean
- **Pattern:** Native `Form` with a logo on a white rounded rectangle, then fields and Sign in (`Views/Auth/LoginView.swift`, 128 lines), covered by `AdaptiveLoginTests`.
- **Vs 12 Dec:** Matches 12 Dec.
- **Slop flags:** Red inline error text (genuine error). Logo plate `RoundedRectangle(14)` at `:33`.
- **Decision:** 

### I11 · Native-ness, previews and tests
- **Slop level:** Minor
- **Pattern:** Heavy use of native pieces: `ContentUnavailableView` 25, `ProgressView` 42, `confirmationDialog` 7, `searchable` 4. A separate `LayoutLab` target with fixtures for layout checks. 3 unit-test files and 1 UI-test file.
- **Vs 12 Dec:** Tests expanded since 12 Dec (`AttendanceLogicTests`, `DemoModeTests`).
- **Slop flags:** Only 1 `#Preview` in 68 files. Only 1 `#available(iOS 26.0, *)` branch, so the app has no iOS 26-specific design work of its own. No emoji or gradients found.
- **Decision:** 

## Android (Compose)

Android/app/src/main/java/com/example/tavattendance: screens 5,766 lines plus kiosk 2,275. Static review only; no emulator on this box, so no screenshots.

### N1 · Theme
- **Slop level:** Real slop
- **Pattern:** `ui/theme/Color.kt`, `Theme.kt`, `Type.kt` (73 lines total): Material 3 with dynamic colour on Android 12+ (`Theme.kt`).
- **Vs 12 Dec:** Unchanged since 12 Dec.
- **Slop flags:** Untouched Android Studio template: `Purple80/40`, `PurpleGrey`, `Pink` colours, and typography with the comment Set of Material typography styles to start with (`Type.kt`) defining only `bodyLarge`. On Android 12+ the app takes the user's wallpaper colours, so it never looks like TAVA or like the iOS app.
- **Decision:** 

### N2 · Status colours
- **Slop level:** Real slop
- **Pattern:** Present, Late, Absent as green, orange and red chips, bars and dots.
- **Vs 12 Dec:** Unchanged since 12 Dec.
- **Slop flags:** 31 hard-coded `Color(0x…)` literals, with iOS system colours pasted in (`0xFF34C759`, `0xFFFF9500`, `0xFFFF3B30`): `screens/RosterScreen.kt:816-818`, `StudentDetailSheet.kt:260-274`, `StudentProfileAttendanceTab.kt:92-128`, `StudentProfileResultsTab.kt:118`, `SessionListScreen.kt:406`, `kiosk/KioskComponents.kt:31-33`, `kiosk/KioskPINDialogs.kt:46`. A different green `0xFF2E7D32` in `kiosk/StudySpaceScreen.kt:129`. No use of the theme for any of them.
- **Decision:** 

### N3 · Screens, navigation and file size
- **Slop level:** Minor
- **Pattern:** Native Material 3: 18 `Scaffold`, 13 `TopAppBar`, `NavigationBar` for tabs (`navigation/AppNavigation.kt:73,126`), 7 `ModalBottomSheet`, 18 `AlertDialog`, 34 `LazyColumn`. 125 uses of `MaterialTheme.colorScheme`.
- **Vs 12 Dec:** Unchanged since 12 Dec.
- **Slop flags:** `screens/RosterScreen.kt` 819 lines, `RetrospectiveSessionScreen.kt` 599, `SessionListScreen.kt` 500. No gradients, shadows or emoji found. Kiosk screens (`screens/kiosk`, 2,275 lines) were checked for colour and size only.
- **Decision:** 

## What I could not check
