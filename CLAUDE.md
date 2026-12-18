# The Sandwich Project Platform

## What This Is
A full-stack management platform for The Sandwich Project, an Atlanta-based nonprofit fighting food insecurity through volunteer-led sandwich collections and group events. The app manages the entire lifecycle: event requests come in from community groups, the intake team coordinates logistics, volunteers sign up, sandwiches get collected and distributed to recipients.

## Tech Stack
- **Frontend**: React 18 + TypeScript, Vite, TailwindCSS, shadcn/ui, TanStack Query
- **Backend**: Express.js + TypeScript, Drizzle ORM, WebSockets (Socket.IO)
- **Database**: PostgreSQL on Neon (branched: dev + production)
- **Hosting**: Replit
- **Email**: Twilio Email API (`POST https://comms.twilio.com/v1/Emails`, `katie@thesandwichproject.org` as default sender). Replaced SendGrid; `@sendgrid/mail` is gone
- **SMS**: Twilio
- **AI**: Mostly **OpenAI** (gpt-5 / gpt-5-mini) — AI chat, AI analyst, intake assistance, email writing help in the event email composer (gpt-5), date suggestions, categorization, impact reports, predictions, receipt processing, smart-search embeddings. **Claude** (Anthropic SDK) is used in exactly one place: sign-in sheet photo parsing (`server/services/signin-sheet-parser.ts`).

For a full module inventory, external-service map, and background-job list, see `docs/README.md`.

## Running the App
```bash
npm run dev        # Development server (NODE_ENV=development)
npm run build      # Production build
npm run start      # Production server (NODE_ENV=production)
npm run check      # TypeScript type check
```
The app runs on a single port — Express serves both the API and the Vite-built frontend.

## Database
- **Production**: Neon Postgres. **Dev**: Replit's built-in Postgres (host `helium`, supplied as `DATABASE_URL` in the workspace; `DEV_DATABASE_URL` is not set)
- **Transactions**: `db` can't run them in production (Neon HTTP driver). When one action writes more than one row or table, use `withTransaction(async (tx) => ...)` from `server/db.ts` and run every query in it through `tx`; it opens a small node-postgres pool to the same database. Send email/texts after it returns, not inside. Example: `server/services/volunteer-hub-writes.ts`
- **Driver**: `server/sql-client.ts` picks it by host — Neon hosts (`*.neon.tech`) use the Neon HTTP driver; anything else (e.g. `helium`) uses node-postgres. The Neon HTTP driver cannot talk to plain Postgres; when it was used against `helium`, every query failed and storage silently fell back to in-memory (`server/storage-wrapper.ts`)
- **Connection logic** is in `server/db-url.ts` — the SINGLE source of truth:
  - Production (`NODE_ENV=production`): Uses `DATABASE_URL` or `PRODUCTION_DATABASE_URL`
  - Development: Uses `DEV_DATABASE_URL`, falls back to `DATABASE_URL`
- **ORM**: Drizzle. Schema defined in `shared/schema.ts` (single file, ~5000 lines)
- **Migrations**: Hand-written SQL files in `/migrations/`. **They run automatically on every server boot** (dev and production) — `server/migrate.ts` executes any file not yet recorded in the `_migrations` table, via `initializeDatabase()` in `server/db-init.ts`. Merging a migration file means it will hit production on the next deploy.
  - Neon's HTTP driver has no transactions, so a file that fails partway can leave some statements applied. Write migrations idempotently (`IF NOT EXISTS`, `IF EXISTS`, etc.).
  - Running SQL by hand in Neon's SQL editor still works, but the file will then also be executed on next boot unless it's recorded in `_migrations` — another reason to keep it idempotent.
  - In development, the running server also checks `migrations/` every minute and applies new files (`server/dev-migration-watcher.ts`), so the dev database can't fall behind production after a `git pull`.
  - **Replit's publish screen makes production's schema match the dev database.** If dev is missing tables that production has, it shows an orange "may permanently remove some data" warning with `DROP TABLE` lines. Never approve that: bring dev up to date first (restart the dev server, or `NODE_ENV=development npx tsx -e "import('./server/migrate.ts').then(m => m.runMigrationsAutomatically()).then(() => process.exit(0))"` in the Shell). `npm run db:migrate` can't reach the dev database (it always uses the Neon driver). Before publishing, `npm run db:compare` (read-only) lists anything production has that dev lacks; if it says NOT SAFE, run `npm run db:sync-dev -- --dry-run` then `-- --apply`, which copies production's structure (no rows) into dev. Replit's `pg_dump` is v16 and production is Postgres 17, so `pg_dump` can't do this.
- `npm run db:push` pushes schema changes via Drizzle Kit (dev convenience, not used for production migrations). **It is destructive**: it drops tables that aren't in `shared/schema.ts` (with their data), truncates tables to add unique constraints, and empties `_migrations`. `drizzle.config.ts` refuses Neon hosts unless `ALLOW_DB_PUSH_TO_NEON=yes`. Never suggest it to fix production drift; write a migration instead.
- **How tables relate is documented in `docs/data-model.md`**: read it before touching people, hosts, regions, volunteers, drivers or recipients. A people/places rebuild is planned there (section 1); don't add new person data to the legacy tables it replaces.

## Schema rules (required for every schema change)
Past schema work skipped these, which is why links between tables live only in app code and the data drifts. They are not optional, and `npm run check:schema` enforces the mechanical ones in CI.

1. **Every link to another table is a real foreign key**, declared in BOTH places:
   - in `shared/schema.ts` with `.references(() => other.id, { onDelete: ... })`, and
   - in the migration SQL (`REFERENCES other(id) ON DELETE ...`). Migrations are hand-written, so the schema declaration alone does NOT create the constraint in the database.
2. **Choose `onDelete` deliberately**: `restrict`, `cascade` or `set null`. Never omit it, and don't use `no action` (Drizzle silently defaults to it, so the check can't tell it from forgetting; use `restrict` instead, which behaves the same). People and anything with history: `restrict` (deactivate instead of deleting). Pure child rows that mean nothing without their parent (e.g. a person's name aliases): `cascade`. Optional links: `set null`.
3. **Every foreign key gets a `relations()` entry** next to its table in `shared/schema.ts` (`one(...)` on the child, `many(...)` on the parent). This is how the schema documents how tables connect.
4. **Link columns end in `_id`.** An `_id` column that is NOT a link (an external system's id, or a polymorphic id paired with a type column) goes in `scripts/schema-integrity-exceptions.json` with a one-line reason. Don't end a column in `_by` (`created_by`, `approved_by`): a link is `created_by_id` with an FK, and a stored name is `created_by_name`. The check flags bare `_by` columns.
5. **Every new table is added to `docs/data-model.md`** in the same PR: name it in backticks, say what one row represents, and update the diagram.
6. **Constrain fixed-value columns** (statuses, sources, roles) with a Postgres `CHECK` in the migration, plus `NOT NULL` / `UNIQUE` wherever the data requires it.
7. **Never add to `scripts/schema-integrity-baseline.json`.** It lists legacy tables that predate these rules and may only shrink. After fixing a legacy violation, run `npx tsx scripts/check-schema-integrity.ts --update` to lock the fix in.
8. **Data backfills are scripts with `--dry-run`, not migration files.** Migrations run automatically on every boot in production; a backfill must be run on purpose, after checking its output against a Neon branch of production.

## Key Environment Variables (in Replit Secrets)
- `DATABASE_URL` — Production Neon connection string
- `DEV_DATABASE_URL` — Dev Neon branch connection string
- `TWILIO_EMAIL_API_KEY`, `TWILIO_EMAIL_API_SECRET` — Email only (restricted Twilio API key: Comms → Emails Read + Create). Never reuse the SMS credentials for email or vice versa
- `EMAIL_FROM_ADDRESS` — Default From address (`katie@thesandwichproject.org`). Must be on the domain verified in Twilio (Email → Domains)
- `EMAIL_TOOLKIT_BCC` — Optional extra copy of toolkit/event emails (defaults to the admin address)
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` — SMS only (plus the Replit Twilio connector)
- `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL` — OpenAI via Replit AI Integrations (most AI features)
- `OPENAI_API_KEY` — Direct OpenAI key (AI analyst, SMS collection parsing, smart-search embeddings, alert generation)
- `ANTHROPIC_API_KEY` — Claude, used only for sign-in sheet photo parsing
- `SESSION_SECRET` — Express session signing
- `NODE_ENV` — `development` or `production`

## Project Structure
```
shared/              # Shared between client and server
  schema.ts          # Drizzle schema (all tables) + Zod validation
  event-status-workflow.ts  # Event status definitions, transitions, validation

server/
  index.ts           # Express app setup, middleware, server start
  db.ts / db-url.ts  # Database connection
  auth.ts            # Authentication (express-session + bcrypt; no Passport)
  routes/            # ~100 route files organized by feature
    event-requests/  # Core event management (split from legacy monolith)
    collections/     # Sandwich collection tracking
    volunteer-event-hub.ts  # Volunteer signup system
  services/          # ~44 service files
    cron-jobs.ts     # All scheduled jobs (auto-complete, reminders, digests)
    email/           # THE email helper (Twilio Email): sending, suppressions, unsubscribe page
    organizations/   # Returning org detection, merge service

client/src/
  App.tsx            # Router — public vs authenticated routes
  pages/             # ~66 page components
  components/        # ~164 components
    event-requests/  # Main feature — cards, tabs, dialogs, context, hooks
    ui/              # shadcn/ui primitives
  hooks/             # Custom hooks (useAuth, useOnboarding, useCollectionsData, etc.)
  lib/               # Utilities (analytics-utils, queryClient, excel-export)
```

## Core Domain Concepts

### Event Requests (the main feature)
The event request pipeline is the heart of the app. Community groups submit requests, and the intake team shepherds them through statuses:

**Status workflow** (defined in `shared/event-status-workflow.ts`):
- `new` → `in_process` → `scheduled` → `completed`
- Side tracks: `standby` (waiting on group), `stalled` (unreachable), `declined`, `cancelled`
- `rescheduled` is **retired** (kept only on old rows until `npm run statuses:retire-rescheduled` moves them): a date change keeps an event `scheduled`; a scheduled event that loses its date goes back to `in_process` with `needs_new_date_since` set ("Needs new date" badge and In Process filter). `normalizeIncomingStatus()` in `server/utils/status-transition-effects.ts` maps any incoming `rescheduled` to `scheduled`
- Status side effects (standby stamp + default check-back date a week out, the needs-new-date marker) live in `statusTransitionEffects()` in the same file, shared by the PATCH/PUT routes and the admin status endpoint. The edit form asks Standby's reason and check-back date inline (`StandbyDetailsSection`), not in a popup
- `non_event` = not a real event request (terminal)
- **Tab counts always add up to All**: `/status-counts` uses `computeEventStatusCounts()` (`shared/event-status-counts.ts`). A row with a blank, removed or unrecognized status (e.g. old `contact_completed`, `postponed`, `''`, `'Scheduled '`) is counted in `needs_review` and listed in a "Needs Review" tab that only appears while there are any. To clear them in bulk: `npm run statuses:reconcile -- --report` (read-only; writes a review file with a proposed status per event from existing rules, or none where no rule applies), approve entries in the file, then `-- --apply --mapping <file> --reviewed-by "<name>" --dry-run` and without `--dry-run`. Apply only moves approved rows whose status hasn't changed since the report, and writes an `audit_logs` row for each
- Transitions are enforced — see `VALID_STATUS_TRANSITIONS` and `isValidTransition()`

### Sandwich Collections
The collections log (`sandwich_collections` table) is the **single source of truth** for sandwich counts. Every total in the app — dashboard, analytics, grant metrics — is computed from this table. Never use `actualSandwichCount` from event requests for totals.

Formula: `total = individualSandwiches + sum(groupCollections[].count)`
Fallback for legacy records: `group1Count + group2Count`

Centralized calculation utilities: `client/src/lib/analytics-utils.ts`

Counts can't be negative or fractional (create, edit and batch edit all check with `invalidCollectionCount()` in `shared/collection-checks.ts`). A new entry with the same host, day and counts as one already logged gets a 409 `POSSIBLE_DUPLICATE_COLLECTION`; the forms ask "Save it again anyway?" and resend with `confirmDuplicate: true` (`submitCollection()` in `client/src/lib/collection-submit.ts`, use it for any new form that logs collections).

### Volunteer Event Hub
Intended to replace SignupGenius. Volunteers browse events and sign up for roles (driver, speaker, general). Events must have `showOnVolunteerHub = true` to appear. Coordinator approves signups. Confirmation emails sent on signup and approval.

### Returning Organization Detection
`server/services/organizations/returning-organization.ts` — checks if an org or contact has worked with TSP before. Runs independently: org matching (exact + fuzzy) AND contact matching (by email or name+phone across all past events). Shows badges on event cards.

## Important Patterns

### Event Request Context
`client/src/components/event-requests/context/EventRequestContext.tsx` is the central state manager for the event requests feature. It owns the active tab, query parameters, dialog visibility, and selected events. All event request components read from this context.

### Data Fetching
- TanStack Query everywhere. Query keys follow the pattern `['/api/endpoint', filterParams]`
- `client/src/components/event-requests/lib/eventRequestsListQuery.ts` builds the query for each tab
- Status counts fetched separately at `/api/event-requests/status-counts`

### Quick Toggle Pattern
Boolean fields on event cards (isConfirmed, addedToOfficialSheet, showOnVolunteerHub) use a `quickToggleBoolean` function that sends `{ [field]: !currentValue }` to the PATCH endpoint. No special server logic needed.

### Driver coverage ("needs drivers")
Every page decides "does this event still need drivers" with `getDriverCoverage()` in `shared/driver-coverage.ts` (Dashboard `/operational-stats`, the `needsDriver` list filter, Events Ops Dashboard, Driver Planning, Action Center, Missing Drivers modal, volunteer opportunities). Rules: regular drivers and the van driver are **separate needs** (a van driver or DHL van never fills a regular slot; an unfilled van slot means not covered); a **tentative** driver holds their slot (no recruiting) but doesn't fill it; self-transport needs neither. Don't hand-roll this math or add the van to `assignedDriverIds.length`. The `drivers_arranged` column is unused (no UI sets it); don't read it. Screens read the details maps (`driverDetails` / `speakerDetails` / `volunteerDetails`) before the `assigned*Ids` arrays, so the two must name the same people: `storage.updateEventRequest` and the Volunteer Hub writes update the map whenever a list is saved without it (`shared/assignment-details.ts`). A tentative person may be on both lists and keeps their map entry. A writer that bypasses storage must apply `detailsPatchForIdChanges()` itself. The Dashboard's Need Drivers tile and staffing chips (and the list the tile opens, `readyForStaffing=true`) only count events that are *ready to staff*: scheduled, today or later, with time, address, sandwich count and types filled in (`isReadyForStaffing()` in `server/utils/staffing-ready.ts`, which reuses the missing-info alert's check).

### Cron Jobs
All in `server/services/cron-jobs.ts` (node-cron, `America/New_York`). Key jobs:
- `autoCompletePassedEvents` — nightly at 12:05am, moves scheduled/rescheduled events past their date to completed
- Expired sessions + password-reset tokens cleanup — nightly at 12:07am (`runExpiredRowsCleanup`). The session store's own prune timer is off (`pruneSessionInterval: false`) and there's no hourly token timer: don't add DB queries on short timers (they keep production's database from idling; field-lock cleanup runs on lock acquire, metrics gauges refresh only when `/monitoring/metrics` is requested)
- `processCheckInReminders` — the **daily event-alert digest** (formerly "check-in reminders"). Checked hourly at :15, sends on the first run at/after **9:00am**. **Hard limit: one digest (email and/or text) per TSP contact per day**, claimed atomically per person by inserting into `event_alert_digest_sends` (`claimDailySlot` in `server/services/check-in-reminder-service.ts`), and none on days nothing is due. Timing rules (every X days for no contact / no updates, once per checkpoint for requested date, daily for scheduled-missing-info, per-alert snoozes) are in `server/services/event-alerts/rules.ts` with unit tests; email content in `event-alerts/digest-email.ts`. "No updates" measures `event_requests.last_human_update_at`, stamped only by signed-in users' edits via `markEventHumanUpdated()` (not the sheet sync or crons); existing events need the one-time `npm run alerts:backfill -- --dry-run` / `--apply` before alerts go live. Admin preview: `/api/event-check-in-reminders/dry-run` and `/dry-run/preview?userId=`. Still in dry-run mode while `CHECK_IN_REMINDERS_DRY_RUN=true`
- Collective Learning auto-log — daily at 6:20pm (prod only), records the standing weekly PBJ count (default 250) as a `submission_method = 'auto_recurring'` collection unless a per-week override (`recurring_collection_overrides`) says they didn't collect or gives a different count. Admin card on the Collections page.
- Volunteer sheet sync — daily at 5:40am (prod only), reads the volunteer Google Sheet into `people` / `volunteer_profiles` (`server/services/people/volunteer-sheet-sync.ts`). Skips until a first sync has been run by hand (`npm run volunteers:sync -- --dry-run` / `--apply`, or "Sync now" on the People page).
- Weekly/admin digests, admin SMS pulse, standby follow-ups, daily error digest — **production only** (bodies return early unless `NODE_ENV=production`)
- Daily SMS digest — 7:10am (prod only). Every text the app sends is recorded in `sms_send_log` by the provider wrapper (`server/sms-providers/send-log.ts`; pass `purpose` to `sendSMS` so the digest says what it was), and the admin gets one email a day listing them (`server/services/sms-log.ts`). There is no per-text email any more
- Monthly AI impact report and prediction alert; daily integration health check; Monday host-availability scrape
- **Disabled jobs** (volunteer reminders, TSP/corporate follow-ups, event-approaching, etc.) are log-only stubs. Note: they pass `{ scheduled: false }`, but node-cron 4.x ignores that option and starts them anyway — if you restore a real body, it will run on schedule immediately.

Separately, `server/background-sync-service.ts` reads the Event Requests Google Sheet into the DB every 30 minutes, except during quiet hours (11pm–6am Eastern, set in `server/config/sheet-sync-quiet-hours.ts`). Manual "sync now" works anytime, and the first run after 6am catches up (every sync reads the whole sheet). That sheet has no ID column and rows move, so a row number alone never says a row was already imported: a row is the same request as a stored event when it has the same organization, email and submission time (within 6 hours, to cover old timezone parsing) and the same message, and no other row still on the sheet owns that event by id (a group can send two requests a few hours apart), via `server/utils/sheet-request-identity.ts`. The sync only inserts; it never edits an imported event.

### Sending Email
Every email goes through `server/services/email` (`sendEmail` / `sendEmailWithResult` / `sendEmailOrThrow`). Never call Twilio or any email API directly.
- Every send passes `emailStream: 'operational' | 'newsletter'`. Operational = assignments, reminders, resets, alerts; newsletter = announcements, shout-outs
- `sendEmail`/`sendEmailWithResult` also send a monitoring copy to the admin (`adminCopy: false` to skip); `sendEmailOrThrow` doesn't unless `adminCopy: true`
- Twilio Email has **no CC, BCC or Reply-To**. The helper sends each CC/BCC/admin copy as its own request, and turns a `replyTo` that differs from From into a "To reply, email …" line at the top of the body. For emails a team member writes, use `buildUserSender()` (`server/utils/user-sender.ts`): it sends FROM their own @thesandwichproject.org address when they have one, so plain Reply works
- Before sending, the helper checks `email_suppressions` (bounces, spam reports, unsubscribes; SendGrid's history was imported) and adds a per-recipient "Manage email preferences / unsubscribe" link to `/api/email-preferences` (public; GET only shows the page, POST changes it, so link scanners can't unsubscribe anyone). Newsletter mail also gets one-click `List-Unsubscribe` headers
- Twilio runs Liquid templating over subject/html/text and **rejects the email (HTTP 400) if it contains `{{ variable }}` with no default**. The helper escapes every `{{` / `{%` so they send as literal text; don't try to use Liquid through it
- `npm run email:test -- you@example.com` sends one real test email

### Minimum text size: 14px
Nothing on screen is smaller than 14px. Use `text-sm` as the smallest size; never `text-xs`, `text-[10px]`-style sizes, or CSS/inline font sizes under 14px. `text-xs` is pinned to 14px in `tailwind.config.ts` as a backstop, and `npm run check:font-size` (CI) fails on any new use. PDF exports (print point sizes) are exempt.

### Onboarding System
`client/src/hooks/useOnboarding.ts` — localStorage-based step tracking. Add new steps to the `OnboardingStep` type and `onboardingContent` map. Wrap UI elements with `<OnboardingTooltip>` from `client/src/components/ui/onboarding-tooltip.tsx`.

## Timezone Handling
The app operates in **Eastern Time** (Atlanta). Server-side date comparisons in cron jobs and status logic use Eastern timezone conversions to prevent UTC drift issues (e.g., at 7pm EST, UTC has already rolled to the next day).

**Date-only event fields** (`scheduledEventDate`, `desiredEventDate`) are Postgres `date` columns (since `migrations/20261206_event_request_dates_to_date.sql`; Drizzle `mode: 'date'`, so server code sees a `Date` at midnight UTC) and arrive in the API as UTC midnight (`"2026-12-02T00:00:00.000Z"`). Other date-only-looking event columns (`tentativeNewDate`, `standbyExpectedDate`, …) are still `timestamp`. Shared helpers for all of this are in `shared/date-utils.ts`: `toDateOnlyKey` / `formatDateOnly` (date-only), `parseTimestamp` / `formatDateTimeInAppTz` (instants; a zoneless SQL timestamp is UTC), `formatRelativeTime`, and `getPresetDateRange` (weeks run Sunday–Saturday, `APP_WEEK_STARTS_ON`). In raw SQL, compare a date column to a day key (`${getTodayString()}::date`), not to an instant like `${new Date()}`, which would match today's events too. `new Date()` / `parseISO()` on that is the evening before in Eastern: the recurring "event shows a day early" bug. On the client, use `parseEventDate`, `eventDayStart` (local midnight, for past/upcoming and days-until math), `eventDateKey` / `groupByEventDate`, `eventDateTime` (sorting), `formatEventDay` (drop-in for `new Date(x).toLocaleDateString(opts)`), `formatDateForDisplay` or `formatDateShort` from `client/src/lib/date-utils.ts`. Don't use `@shared/date-utils`' `parseDateOnly` on the client for event dates (it's only for plain `YYYY-MM-DD`), and don't glue `'T00:00:00'` onto one (Invalid Date for a timestamp). On the server, compare event days as strings against Eastern today (`isDateInPast` / `isDateInFuture` / `getTodayString`), never against `new Date()` or a midnight/noon `Date`: a same-day event is stored at midnight, so it reads as already past. The server runs in UTC, where these values are already the right day; format them with `timeZone: 'UTC'`, never `America/New_York`. `npm run check:event-dates` (CI) fails on new `new Date(...EventDate)` / `parseISO(...EventDate)` (including calls split across lines), on a variable assigned from `getEffectiveEventDate()` / `*EventDate` that is then passed to `new Date` / `parseISO` / `parseDateOnly` or has a time glued on, and on any client `parseDateOnly(...)` other than `parseDateOnly(getTodayString())`. It doesn't cover the server; its baseline (`scripts/event-date-parsing-baseline.json`) is empty, every existing use has been fixed, and it can't grow: `-- --update` refuses to raise a count, and CI compares it with the base branch's. Client Jest tests run in `America/New_York` (`jest.config.client.js`) so these shifts fail in tests.

## Authentication
Session-based auth using `express-session`, with sessions stored in Postgres (`sessions` table) via `connect-pg-simple` and passwords hashed with `bcrypt`. Session setup is in `server/routes.ts`. **Passport is in `package.json` but is not imported anywhere** — don't build on it. Most API routes use `isAuthenticated` middleware (`server/middleware/auth.ts`). A few routes are public (login, signup, password reset, SMS opt-in pages, Twilio webhooks). The volunteer hub currently requires login but is planned to get a public-facing page.

## Common Gotchas
- **Database branch confusion**: When running migrations or SQL queries, always verify you're targeting the correct Neon branch (dev vs production). The app and the Neon console may be pointing at different branches.
- **Schema is one giant file**: `shared/schema.ts` is ~5000 lines. Search by table name (e.g., `eventRequests`, `sandwichCollections`, `eventVolunteers`).
- **Event requests legacy routes**: `server/routes/event-requests-legacy.ts` is a ~5400-line monolith. New routes are being split into `server/routes/event-requests/*.ts`, but the legacy file is **still mounted** (via `server/routes/event-requests/index.ts`) and still serves live traffic — don't treat it as dead code.
- **Pre-existing TypeScript errors**: `tsc --noEmit` will show errors in test files and some components. These are pre-existing and don't block the app from running.
- **Corporate priority no longer exists**: The flag, its follow-up protocol, alerts, badges and quick filter were removed. The `is_corporate_priority`, `corporate_priority_marked_*`, `requires_core_team_member`, `core_team_member_notes` and `corporate_follow_up_protocol` columns are kept for history only; the PATCH/PUT handlers strip them from updates. The separate "corporate" *organization category* (company vs. school, church, etc.) is unrelated and still in use.
- **The `postponed` status no longer exists**: It was removed and merged into `standby`. Historical data columns (postponementReason, wasPostponed, etc.) still exist in the schema for audit purposes.
- **Planning sheet rows are matched by row ID first**: `event_requests.planning_sheet_sync_id` holds the row's `sync_id` (a UUID in the column headed `sync_id`). Push, Send/Update Row and the in-app import match by it before group name + date, and link events as they go (`server/services/planning-sheet-sync-match.ts`, `planning-sheet-sync-id-store.ts`). The app writes an ID only into a blank `sync_id` cell, never over one. The Apps Script's `syncId` field is the row ID; `eventId` is the app's numeric id. Details in `docs/planning-sheet-update-from-sheet.md`. **Each year has its own tab** (`2026 Groups`, `2027 Groups` — formerly `Preliminary 2027`; old names of renamed tabs go in `RENAMED_PLANNING_TABS` in `server/services/planning-sheet-headers.ts` so pending proposals still apply): pushing/proposing an event writes to its year's tab by its scheduled (else desired) date via `getPlanningSheetServiceForEvent()`, and a proposal is applied to the tab it was made for. Add a line to `PLANNING_SHEET_TAB_BY_YEAR` in `server/planning-sheet-sync-service.ts` when a new year's tab is created; other years and undated events use the default tab (`PLANNING_SHEET_WORKSHEET_NAME`, else `2027 Groups`), which is also the only tab the in-app import reads.
- **Embedding external pages in iframes**: The app uses a strict Content-Security-Policy. To embed an external URL in an `<iframe>`, the origin must be listed in `frameSrc` in `server/index.ts`. If the source also sets `X-Frame-Options: DENY/SAMEORIGIN` (Gamma sites, Replit-hosted apps, etc.), the iframe will still be blocked even with CSP allowed — in that case route through `/api/proxy/page?url=...` (see how `important-links.tsx` embeds the toolkit and donor management tabs). If the embed also fetches API data from that origin, add it to `connectSrc` too.
