# Data Model

How the tables in `shared/schema.ts` relate to each other, and the rules that
keep them consistent. **This file is part of the schema.** A PR that adds or
changes a table updates this file in the same PR.

- The rules every schema change must follow are in **CLAUDE.md → "Schema rules"**.
- `npx tsx scripts/check-schema-integrity.ts` (`npm run check:schema`) enforces
  the mechanical parts. It fails on any table not named here in backticks.
- Legacy tables that predate these rules are listed in
  `scripts/schema-integrity-baseline.json`. That list only shrinks.

Sections:

1. [People & places: target design](#1-people--places-target-design-planned) *(planned, not built yet)*
2. [People & places: current tables](#2-people--places-current-tables-legacy) *(what exists today)*
3. [Conventions](#3-conventions)
4. [Open decisions](#4-open-decisions)
5. [Email](#5-email)

---

## 1. People & places: target design (PLANNED)

> **Status: agreed design, not built.** Nothing in this section exists in the
> database yet. It's built in phases (see "Build order" below), and each phase
> moves its tables from here into the live documentation.

### Why

Today one human can be stored in up to five tables (`users`, `volunteers`,
`drivers`, `host_contacts`, `contacts`). Each copy has its own phone, address
and van approval, and they drift apart. `server/services/host-contact-volunteer-sync.ts`
exists only to copy hosts into `volunteers`. The design below stores each
human once and gives them roles.

### Diagram

```mermaid
erDiagram
    people ||--o{ users : "may have logins"
    people ||--o{ person_name_aliases : "known spellings"
    people ||--o| volunteer_profiles : "if is_volunteer"
    people ||--o| driver_profiles : "if is_driver"
    people ||--o| host_profiles : "if is_host"
    driver_profiles ||--o{ driver_vehicles : owns
    regions ||--o{ host_profiles : groups
    regions ||--o{ regions : "historic rolls up into"
    people ||--o{ legacy_person_ids : "old ids map here"
    regions ||--o{ people : "chapter members (UGA)"
    people ||--o{ person_review_flags : "needs a decision"
    people ||--o{ sheet_sync_values : "last value each sheet gave"
    people ||--o{ sheet_field_conflicts : "sheet vs app, to decide"
    sheet_sync_runs ||--o{ sheet_field_conflicts : "found by"

    people {
        int id PK
        text first_name
        text last_name "'' when unknown"
        text name_source "self_verified > self_reported > admin_entered > sheet > legacy_import"
        text email
        text phone
        text address
        bool is_volunteer
        bool is_driver
        bool is_van_driver
        bool is_host
        bool is_team_member "has an app login, minus guests"
        bool is_board_member
        bool is_advisory_board_member
        bool is_intake_team
        bool is_active
        int chapter_region_id FK "regions, kind = chapter"
    }
    users {
        varchar id PK
        int person_id FK
        varchar email "login"
        varchar password
        varchar role
        jsonb permissions
    }
    person_name_aliases {
        int id PK
        int person_id FK
        text alias
        text source "legacy table, volunteer_sheet, driver_sheet or manual"
        timestamp first_seen
    }
    host_profiles {
        int id PK
        int person_id FK
        int region_id FK
        text hours
        bool weekly_active "Monday scrape"
        bool is_former_host
    }
    regions {
        int id PK
        text name
        text status "active | historic"
        int rolls_up_into_region_id FK
    }
    legacy_person_ids {
        text source_table "users | volunteers | drivers | host_contacts | contacts"
        text source_key "the old row's id, as text"
        int person_id FK
    }
```

### Tables

| Table | One row per | Notes |
|---|---|---|
| `people` | human TSP knows | Identity + role flags. Replaces the person data in `volunteers`, `drivers`, `host_contacts`, `contacts`, and the non-login parts of `users`. First and last name are stored separately (matching compares last names and first-name nicknames); the display name is the two joined. `email` is not unique: couples share one. `chapter_region_id` links chapter members (UGA students) to their chapter. **Built (step 4); empty until the step 5 backfill.** |
| `users` (slimmed) | login account | Login only: email, password, role, permissions, `person_id`. Van approval, address, phone and willingness fields move off `users`. `person_id` exists (step 4) and is null until the backfill; several logins may point at one person (some staff have two). |
| `person_name_aliases` | spelling of a person's name | Every spelling seen in any sheet or legacy table. Used for matching and for the name-verification worklist. |
| `volunteer_profiles` | person who is or was a volunteer | **Built (step 7).** From the volunteer sheet (read-only in the app): `availability_status` (`active`, `temporarily_unavailable` = away but coming back, `inactive`), `on_recruitment_list` (sheet "Event Volunteer Email List"; false = never on recruitment emails but can be asked one-to-one), `location` (free text), `sheet_notes`, `on_sheet`, `last_seen_on_sheet_at`. App-owned: `experience_level`, `training_completed`. **Recruitment emails go to people who are on the list and `active`.** |
| `sheet_sync_runs` | one run of a sheet sync | Which sheet, scheduled or manual (and by whom), status, and the report (`summary`: added / updated / flagged / missing). |
| `sheet_sync_values` | shared field of a person, per sheet | The value the sheet last gave for `name`, `email` or `phone`: the "last synced value" in rule 8. |
| `sheet_field_conflicts` | field where the sheet and app disagree | Rule 8's review list: a real conflict, a malformed sheet value, or a possible one-digit phone typo. Resolved by choosing the sheet's value or keeping the app's. |
| `driver_profiles` | person with `is_driver` | Availability, cooler status, agreement signed, weekly driver. `driver_vehicles` hangs off this. Which legacy `drivers` columns carry over is decided by the data audit. |
| `host_profiles` | person with `is_host` | Region, hours, weekly-active, former host. **Hosts are people**; their address lives on `people`. |
| `regions` | place collections are logged under | What the legacy `hosts` table actually holds. Has a `kind`: `region` (an area hosts belong to, e.g. Alpharetta), `site` (a partner that collects on its own, e.g. Collective Learning) or `chapter` (e.g. UGA). Historic names stay as `historic` rows, optionally pointing at the current region they roll up into. The agreed list is in "Collection sites and regions" below. |
| `person_review_flags` | open question about a person | Things the backfill (or a later sheet sync) couldn't settle: contact conflict, shared contact, one record naming two people, abbreviated name, possible duplicate, no longer on a sheet (`not_on_sheet`), added from a sheet row that matched nobody (`new_from_sheet`). `resolved_at` / `resolved_by_user_id` / `resolution` record the decision. The "needs a decision" list on the People admin page. |
| `legacy_person_ids` | old row id | Maps old ids (`volunteers` 12, `drivers` 5, `host_contacts` 3, ...) to the new person: `source_table` + `source_key` (text, since `users` ids are strings), unique together. Keeps the `"volunteer-12"` style strings in `event_requests.assigned_*_ids` resolving. |
| `recipients` | recipient organization | **Stays separate** from `people`. Recipients never volunteer, drive or host, and carry very different data. |

### Rules

1. **The flag is the switch; the profile row is just details.**
   - Turning a role on sets the flag. An empty or missing profile is allowed.
   - Turning a role off sets the flag false and **keeps** the profile row.
     Re-enabling restores everything.
   - Never delete a profile row to remove someone from a role.
2. **People are deactivated, never deleted.** Foreign keys to `people` use
   `onDelete: 'restrict'`. Past events, collections and assignments must
   always resolve to a person.
3. **Names only get upgraded, never downgraded.** `people.name_source` ranks
   where the name came from:
   1. `self_verified`: the person confirmed it directly
   2. `self_reported`: they typed it themselves. Every legacy driver with
      `surveySubmitted = true` qualifies: the name was entered by hand from
      their survey response.
   3. `admin_entered`: typed or corrected by an admin on the People page
      (without ticking "this person confirmed this spelling")
   4. `sheet`: from a coordinator's Google Sheet
   5. `legacy_import`: from an old table

   A lower-ranked source never overwrites a higher-ranked name. The new
   spelling is stored in `person_name_aliases` instead of being thrown away.
4. **Matching order** (sheet sync and the legacy backfill):

   | Situation | Result |
   |---|---|
   | Exact full name (case/whitespace-insensitive) or a known alias | auto-match |
   | Same last name; first name is a known nickname (Laurie/Laura, Bill/William) or 1–2 letters off (Jon/John) | auto-match **only if** it is the sole candidate with that last name and email/phone don't contradict |
   | Same as above with more than one candidate (family members) | flag for review |
   | First name matches, last name slightly off (Myler/Mylar) | flag for review |
   | Email or phone matches, name doesn't | auto-match, record the alias |
   | Nothing matches | "possible new person" in the sync report |

   The app only reads sheets (Viewer access), so it doesn't write an id back.
   A matched row is recognized next time by the email or name it last synced
   (`sheet_sync_values`), then by the rules above.
5. **Full names are visible** to everyone with app access. The
   first-name/last-initial convention belongs to the separate host-finder app
   and will be handled if and when that app is connected.
6. **Historic region names are never rewritten.** `sandwich_collections.host_name`
   keeps the name recorded at the time; reporting rolls historic regions up via
   `regions.rolls_up_into_region_id`. (Today `server/bulk-map-hosts.ts` and the
   host-rename path in `server/database-storage.ts` rewrite old collection rows.
   That behaviour goes away.)

   The only roll-up logic in the app today is a naming convention: a combined
   region is named with a slash (e.g. "Dunwoody/PTC"), and the "Include
   Historical Data" toggle in `client/src/components/host-analytics.tsx` also
   counts collections logged under each part ("Dunwoody", "PTC"). Historic
   names that don't follow that pattern aren't connected to anything. The
   mapping is built in step 2: the audit lists every distinct
   `sandwich_collections.host_name` with its record count and first/last date,
   proposes a mapping for the slash-named ones, and leaves the rest for a person
   to assign. (`server/bulk-map-hosts.ts` holds a `"Group 1"` → `"West Metro"`
   style mapping that doesn't match known region names; the audit checks
   whether any of those names exist in the data.)
7. **Google Sheet sync**: someone missing from the sheet is marked "not on
   sheet," never deleted. Every sync writes a report (added / updated /
   flagged / possible new).
8. **Sheet vs app conflicts: the sheet wins by default, but app edits are
   allowed and never silently lost.** For each field the sheet owns, the sync
   stores the value it last read from the sheet (`last_synced_value`). On each
   sync it compares three values: the sheet now, the app now, and the last
   synced value.

   | Sheet since last sync | App since last sync | Result |
   |---|---|---|
   | unchanged | unchanged | nothing to do |
   | changed | unchanged | sheet value applied |
   | unchanged | edited in the app | app edit kept; the sheet is not touched |
   | changed | edited in the app, and they differ | **conflict**: goes to a review list where someone picks which value wins |
   | sheet value is malformed (phone not 10 digits once formatting is stripped, email without `@`/domain) | any | sheet value **not** applied; flagged "sheet value looks wrong" |
   | sheet and app phone differ by a single digit | any | flagged "possible typo" for review, never auto-applied |

   Phone numbers are compared after stripping formatting, so `(404) 555-1234`
   and `404.555.1234` are the same number and never count as a change.

   **First sync** (no last synced value yet): blank app fields are filled from
   the sheet; fields where the app and sheet already disagree go to the review
   list, with an "accept the sheet for all of these" option for the bulk case.

   Writing app edits back into the sheet is out of scope for now. The review list
   and the sync report show app edits the sheet doesn't have, so a coordinator
   can update the sheet by hand.

### Collection sites and regions (agreed 2026-11-19)

Decided with the director from the step 2 audit of production. Every name that
appears in `sandwich_collections.host_name` gets a `regions` row; old
collection rows keep their original text.

**Active**

| Name | `kind` | Notes |
|---|---|---|
| Alpharetta | `region` | |
| Dunwoody/PTC | `region` | PTC = Peachtree Corners |
| East Cobb/Roswell | `region` | |
| Sandy Springs/Chastain | `region` | |
| Intown/Druid Hills/Oak Grove/Chamblee/Brookhaven/Buckhead | `region` | |
| Flowery Branch | `region` | Active; collection numbers are often late |
| Collective Learning | `site` | Treated like any other collection site. Auto-logs a standing weekly count (see Cron Jobs in CLAUDE.md) |
| UGA | `chapter` | TSP chapter in Athens; also a collection site. Some app users are UGA students and need a person-to-chapter link (designed with `people`, step 4) |
| Unassigned | `region` | Placeholder for hosts not yet given a region |

**Historic, rolled up into a current region** (reports showing a region's full
history include these)

| Old name | Rolls up into |
|---|---|
| Sandy Springs | Sandy Springs/Chastain |
| Buckhead, Oak Grove, Decatur, Glenwood Park | Intown/Druid Hills/Oak Grove/Chamblee/Brookhaven/Buckhead |
| Peachtree Corners | Dunwoody/PTC |

**Historic, retired** (no current home; kept under their own name): Dacula
(closed), Snellville, Woodstock (never opened), Intown/Druid Hills,
Lenox/Brookhaven, New Chastain, Chamblee/N Brookhaven, Lilburn, Roswell,
College Park, Suwanee/JC/Duluth.

**OG Sandwich Project**: historic, kept on its own. It's how collections were
recorded before locations were tracked (2020–21).

**Groups are not a region or site.** Group drop-offs are their own kind of
record. One may be linked to the host/region it came through, or to nothing;
both are valid, and the group's own data is what matters. Today they're logged
with `host_name = 'Groups'` or under a region's `group_collections`; the
`regions` work must not turn "Groups" into a region.

### Roles (agreed 2026-11-19)

| Flag | Set by the backfill from | Notes |
|---|---|---|
| `is_driver` | an active `drivers` row | Later owned by the driver roster sync |
| `is_host` | a `host_contacts` row not marked former host | |
| `is_volunteer` | an active `volunteers` row (not a host's machine copy), or a host marked "Also a volunteer" | Low until the volunteer sheet sync (step 7); the sheet is the real list |
| `is_van_driver` | `van_approved` true in any record | |
| `is_team_member` | an active app login | Everyone with a login is on the team, apart from the odd guest (switched off by hand). Informational only |
| `is_board_member` | nothing (added 2026-11-20) | Ticked by hand on the People page. Informational only |
| `is_advisory_board_member` | nothing (added 2026-11-20) | Ticked by hand. Informational only |
| `is_intake_team` | nothing (added 2026-11-20) | Event intake team. Ticked by hand. Informational only: app access still comes from the login's permissions |

Speaker is a retired role and isn't modeled. Committees aren't modeled.

### Sheet sources

| Sheet | Sets | Status |
|---|---|---|
| Volunteer sheet ("All Volunteers" tab; columns Name, Email, Phone, Status, Event Volunteer Email List, Source, Location, Notes) | `is_volunteer` + `volunteer_profiles`; name/email/phone on `people` by rule 8 | **step 7**, agreed 2026-11-20: read daily plus a "Sync now" button; Status must be Active, Temporarily unavailable or Inactive (anything else is flagged, not guessed); `is_volunteer` is on unless Status is Inactive; rows missing from the sheet are flagged `not_on_sheet`, never changed; unmatched rows become new people flagged `new_from_sheet`; the Source column is ignored |
| Recipient sheet | `recipients` | independent of `people`; can be built any time |
| Driver roster (driver coordinator's sheet) | `is_driver` / weekly driver | **blocked**: sheet needs cleanup to one row per person first |

### Build order

Each step is its own PR.

0. Schema rules, the integrity check, and this document. ✅
1. Recipients directory: plain list as the default view; the detailed views move to a secondary tab. ✅
2. ✅ Data audit (read-only, `npm run audit:people`): duplicates across the five people tables, conflicting phones/emails, abbreviated "First L." names, survey-driver names edited after entry, distinct region names in `sandwich_collections` (with counts and date ranges, plus a proposed historic roll-up), and a **column-usage report for `drivers`** (per column: how many rows have a value, and how recently one was set) so the `driver_profiles` columns are chosen from real data.
3. `regions` table + historic roll-up mapping. The table is created by `migrations/20261120_create_regions.sql`; its rows come from `npm run regions:seed -- --dry-run` / `--apply` (`scripts/seed-regions.ts`, which holds the agreed list below and reports any collection-log name still without a row). Nothing in the app reads `regions` yet.
4. `people`, `person_name_aliases`, `legacy_person_ids`, `users.person_id` (additive only): `migrations/20261121_create_people.sql`. Empty until step 5.
5. Backfill script with `--dry-run` (`npm run people:backfill -- --dry-run` / `--apply`, `scripts/backfill-people.ts`). One-shot; applies the matching rules above and the roles listed under "Roles" below; writes `person_review_flags` for anything it can't settle. **A script, not a migration**: migrations run automatically on every boot, including production. Tested against a Neon branch of production.
6. ✅ **People admin page** (super admin and admin): everyone in `people` with search and filters, a checkbox per role, the active switch, each person's full record (contact, other spellings, old records, chapter), and the "needs a decision" list from `person_review_flags` with buttons to resolve them.
7. Volunteer sheet sync and volunteer directory. **7a (sync) built:** `npm run volunteers:sync -- --dry-run` / `--apply`, a daily job (after the first hand-run sync), and `/api/people-admin/volunteer-sync` for the People page's "Sync now". 7b: People page shows volunteer details, "Sync now" and the sheet-vs-app questions. 7c-1 (built): the Volunteers Directory page reads `people` + `volunteer_profiles` (`/api/volunteer-directory`), with the old list one click away. Sheet-owned fields stay read-only there (an "Open the volunteer sheet" button links to it); admins click a name to edit the person in the People panel; experience and training are edited inline (`PATCH /api/volunteer-directory/:personId`, VOLUNTEERS_EDIT). 7c-2: event assignment picks from `people`. 7c-3: driver planning, route map and host-volunteer copies move over; the old list retires.
8. Host directory reads from `people` + `host_profiles`.
9. Recipient sheet sync.
10. Driver roster sync (after the driver coordinator's sheet is cleaned up).
11. Retire the legacy people tables: read-only first, removed later.
12. Move the database off Replit's built-in database to our own Neon account. Replit bills by how long the database is active (about $60/month); Neon directly should cost much less. It also ends the publish screen's schema syncing (see below), because dev and production become two Neon branches that our migrations keep in step. To plan: copy production into the new Neon project and check row counts table by table; point `DATABASE_URL` (production) and `DEV_DATABASE_URL` (a Neon dev branch) at it, keeping `server/db-url.ts` the only place that decides; a short write freeze during the switch; keep the old database untouched for a few weeks as a fallback.

**Before every publish (until step 12):** run `npm run db:compare`. Replit's publish screen makes production's structure match the dev database, deleting anything dev lacks. If it says NOT SAFE or NOT READY, run `npm run db:sync-dev -- --apply` first. This removed `person_review_flags` and `people.is_team_member` from production on 2026-11-19, and `recurring_collection_overrides` in October.

---

## 2. People & places: current tables (LEGACY)

What exists today. Everything here is slated for replacement by section 1
except `recipients`, `recipient_tsp_contacts` and `driver_vehicles`.

```mermaid
erDiagram
    hosts ||--o{ host_contacts : "host_id (no FK)"
    host_contacts ||--o| volunteers : "volunteers.host_contact_id (no FK, synced copy)"
    hosts ||--o{ drivers : "host_id (no FK)"
    hosts ||--o{ volunteers : "host_id (no FK)"
    drivers ||--o{ driver_vehicles : "driver_id (no FK)"
    users ||--o{ event_volunteers : "volunteer_user_id (FK, set null)"
    recipients ||--o{ recipient_tsp_contacts : "recipient_id"
    users ||--o{ recipients : "tsp_contact_user_id (no FK)"
```

| Table | What it really holds | Known problems |
|---|---|---|
| `users` | Login accounts, **plus** van approval, address, phone and event-role willingness/approval | Mixes "can log in" with "who is this person." |
| `volunteers` | Volunteers | ~20 columns copied from `drivers`. Rows linked to host contacts are machine-maintained copies. |
| `drivers` | Drivers | ~45 columns, many of uncertain use (decided by the data audit). |
| `driver_vehicles` | A driver's vehicles | `driver_id` has no FK. |
| `driver_agreements` | Driver agreement submissions | Keyed by email, not by person. |
| `hosts` | **Regions** (e.g. "Alpharetta"), despite the name | The misnaming is why `host_contacts` exists. |
| `host_contacts` | **The actual hosts** (people) | `host_id` has no FK. Its own van approval and driver-agreement flags. |
| `contacts` | Generic catch-all contact list | Overlaps all of the above. |
| `recipients` | Recipient organizations | Fine as a separate table. |
| `recipient_tsp_contacts` | TSP people assigned to a recipient | |
| `event_volunteers` | Volunteer Hub signups | Points at `users`, so only people with logins can be linked. |
| `event_requests` | Event requests | `assigned_driver_ids` / `assigned_volunteer_ids` / `assigned_speaker_ids` are text arrays of strings like `"volunteer-12"`, `"driver-5"`, `"host-contact-3"`, `"user-abc"`. These can't be FKs; `legacy_person_ids` keeps them resolvable. |
| `sandwich_collections` | Collections log (source of truth for counts) | Region stored as text in `host_name`, not an id. |
| `sandwich_distributions` | Sandwiches delivered to recipients | `host_id`, `recipient_id` have no FK. |

Van approval is currently stored in four places: `users.van_approved`,
`drivers.van_approved`, `volunteers.van_approved`, `host_contacts.van_approved`.
In the target design it is one flag: `people.is_van_driver`.

---

## 3. Conventions

- **Link columns end in `_id`** and are real foreign keys with a `relations()` entry.
- **An `_id` column that isn't a link** (an external system's id, or a
  polymorphic id paired with a `type`/`table_name` column) is listed in
  `scripts/schema-integrity-exceptions.json` with the reason. Prefer a clearer
  name for new ones (`google_sheet_row_id`, `stream_user_id`).
- **Text arrays of ids** (`event_requests.assigned_*_ids`) are legacy. Don't add
  new ones; use a join table with real FKs instead.

---

## 4. Open decisions

- **Driver roster:** what the driver coordinator's sheet becomes once cleaned up, and whether
  all of her drivers also count as volunteers.
- **`driver_profiles` columns:** which of the ~45 legacy `drivers` columns are
  actually used. Decided from the step 2 column-usage report.

Resolved:

- **Sheet vs app on conflicts:** three-way comparison; see rule 8 in section 1.
- **Historic regions:** decided from the step 2 audit; see "Collection sites
  and regions" in section 1.

---

## 5. Email

```mermaid
erDiagram
    email_suppressions {
        serial id PK
        text email "lowercased; UNIQUE with scope"
        text scope "newsletter | operational | all"
        text reason "unsubscribe | bounce | spam_report | invalid | manual"
        text source "sendgrid_import | unsubscribe_link | one_click | admin"
    }
```

| Table | One row is | Notes |
|---|---|---|
| `email_suppressions` | One address the app must not send a kind of email to | Keyed by address, not by person, on purpose: most recipients (event contacts, volunteers without logins) have no `users`/`people` row, so there is no FK. The email helper (`server/services/email/`) checks it before every send. Filled by the public email preferences page, one-click List-Unsubscribe, and the one-off `scripts/import-sendgrid-suppressions.ts`. |

Scopes: `newsletter` blocks newsletter/announcement mail, `operational` blocks
operational mail, `all` blocks everything. The admin monitoring copy is never
suppressed.

---

## 6. Event alerts

The daily digest email TSP contacts get about their events (formerly "check-in
reminders"). Timing rules: `server/services/event-alerts/rules.ts`. Runner:
`server/services/check-in-reminder-service.ts`. Settings live in
`users.metadata.checkInReminderPreferences` (one set per person, all events).

```mermaid
erDiagram
    event_requests ||--o{ event_check_in_reminders : "event_request_id (FK, cascade)"
    users ||--o{ event_check_in_reminders : "user_id (FK, cascade)"
    event_requests ||--o{ event_reminder_snoozes : "event_request_id (FK, cascade)"
    users ||--o{ event_reminder_snoozes : "user_id (FK, cascade)"
    users ||--o{ event_alert_digest_sends : "user_id (FK, cascade)"

    event_check_in_reminders {
        int event_request_id
        varchar user_id "the TSP contact it was sent to"
        varchar rule_type "UNIQUE with event + user"
        timestamp last_sent_at "drives 'every X days'"
        text last_sent_key "requested-date checkpoint: '<date>:<days out>'"
    }
    event_reminder_snoozes {
        int event_request_id
        varchar user_id
        varchar rule_type "NULL = whole event (legacy); CHECK active alert types"
        timestamp snoozed_until "midnight Eastern of the day it returns"
        bool active "one active per event + user + alert"
    }
    event_alert_digest_sends {
        varchar user_id PK "FK users.id ON DELETE CASCADE"
        date sent_on PK "Eastern calendar day"
    }
```

| Table | One row is | Notes |
|---|---|---|
| `event_check_in_reminders` | What was last sent for one alert, on one event, to one person | Written when a digest goes out. Each run first deletes rows that no longer apply (event reassigned or deleted, or moved to a status that alert doesn't cover), so a returned event or a status reversal gets fresh alerts. Rows for an alert the person turns off are deleted when they save, so turning it back on starts fresh. Legacy columns (`enabled`, `threshold_days`, `frequency`, `channel`, `next_due_at`) are no longer read. |
| `event_alert_digest_sends` | One daily digest sent to one person on one Eastern day | The once-a-day limit. A run claims the day by inserting this row before sending (the primary key rejects a second claim) and deletes it if nothing was delivered, so the next hourly run retries. Its own table, not `users.metadata`, because settings saves rewrite that whole blob and could erase a claim mid-send. |
| `event_reminder_snoozes` | One "remind me again in N days" pause | Created from the email's confirm step (`AlertSnoozeFromLink.tsx`). Ends when it expires (the alert returns in that day's digest) or when its problem is fixed. Capped server-side to end by the day before the event, and re-checked daily: if the event's date moves up to tomorrow or today, no snooze silences it. |

`event_requests.last_human_update_at` is what "no updates" measures: stamped by
`markEventHumanUpdated()` (`server/services/event-alerts/human-update.ts`) on
successful writes by a signed-in user (every `/api/event-requests/:id/...`
write, the body-id routes, notification action buttons), never by the Google
Sheet sync or cron jobs (which do bump `updated_at`). New events default to
`now()`. Events that existed before the column are filled once by
`npm run alerts:backfill` (dry run first); until then the alert falls back to
`updated_at`.

Both tables' `event_request_id` / `user_id` links are foreign keys with
`ON DELETE CASCADE` (`migrations/20261213_event_domain_foreign_keys.sql`):
an alert's state means nothing without its event or its person. See
section 10 for the rest of the event tables.

---

## 7. SMS log

Every text the app sends, kept so the admin gets one daily digest instead of
an email per text. Written by the SMS provider wrapper
(`server/sms-providers/send-log.ts`, applied to every provider the factory
creates) and by the one direct-Twilio fallback in `server/sms-service.ts`.
The 7:10 AM ET cron (`sendDailySmsDigest()` in `server/services/sms-log.ts`,
production only) emails everything not yet digested.

```mermaid
erDiagram
    sms_send_log {
        serial id PK
        timestamp sent_at
        varchar recipient_last4 "last 4 digits only"
        text body
        text purpose "e.g. 'Weekly reminder - Dunwoody/PTC'"
        varchar provider "CHECK twilio / phone_gateway / twilio_direct"
        bool success
        text provider_message_ref "Twilio SID; not a link"
        text error
        timestamp digest_sent_at "NULL = not in a digest yet"
        timestamp digest_claimed_at "a digest run is sending it"
    }
```

| Table | One row is | Notes |
|---|---|---|
| `sms_send_log` | One text the app sent, or tried to send | No foreign keys: recipients are phone numbers, often people with no `users` row, and only the last 4 digits are kept. A digest run claims rows (`digest_claimed_at`) before emailing and marks them sent (`digest_sent_at`) only once the email is accepted. A failed email releases the claim; a run that never finishes (server restart mid-send) leaves a claim that goes stale after an hour and is taken by the next run. So no text is lost, and two runs can't send the same text. Digested rows older than 90 days are deleted by the same job. |

---

## 8. Collection reminders

Who gets each weekly-monitoring location's "numbers haven't been submitted"
reminder, by email and by text. Picked by an admin on the Weekly Monitoring
page or in User Management ("Collection reminder contacts"). Resolved by
`getReminderContacts()` in `server/weekly-monitoring.ts`; a location with no
rows uses the built-in defaults there.

```mermaid
erDiagram
    host_contacts ||--o{ collection_reminder_recipients : "host_contact_id (FK, cascade)"
    users ||--o{ collection_reminder_recipients : "created_by_id (FK, set null)"

    collection_reminder_recipients {
        serial id PK
        text location "weekly-monitoring location name; UNIQUE with contact"
        int host_contact_id FK "host_contacts.id ON DELETE CASCADE"
        varchar created_by_id FK "users.id ON DELETE SET NULL"
        text created_by_name
    }
```

| Table | One row is | Notes |
|---|---|---|
| `collection_reminder_recipients` | One host contact picked to get one location's weekly collection reminder | `location` is the curated weekly-monitoring name (`EXPECTED_HOST_LOCATIONS`), not a `hosts` link: one location can span several host records. A text only goes out if the contact also matches an active app user who has confirmed text sign-up for collection reminders (`selectReminderRecipients()` in `server/utils/reminder-recipients.ts`). Former hosts are skipped. Links to the legacy `host_contacts`; when the people rebuild replaces it, these move with `legacy_person_ids`. |

## 9. Work logs and pay runs

Contractors (and anyone with a work-log permission) log their hours on the
Work Log page. Payroll staff (`WORK_LOGS_TIMESHEETS`) review work by
Eastern Saturday–Friday weeks in fixed two-week periods. Finalizing a
timesheet locks its selected entries and records them as paid. The
hours-only CSV is available from timesheet history. Earlier entries that
have never been included can carry forward into the next timesheet. The retired
`pay_hold_note` column remains in existing databases for historical notes.
Payroll treats previously held entries as ordinary outstanding hours.
Helpers are in `shared/work-log-pay.ts`. The routes are
`server/routes/work-logs.ts` and `server/routes/work-log-pay.ts`.

```mermaid
erDiagram
    work_log_pay_batches ||--o{ work_logs : "pay_batch_id (FK, set null)"
    work_log_pay_batches ||--o{ work_log_pay_lines : "batch_id (FK, cascade)"
    users ||--o{ work_log_pay_lines : "user_id (FK, restrict)"
    users ||--o{ work_log_pay_batches : "user_id: whose pay (FK, restrict)"
    users ||--o{ work_log_pay_batches : "created_by_id / approved_by_id / sent_by_id (FK, set null)"
    users ||--o{ work_logs : "entered_by_id (FK, set null)"
    work_log_pay_batches ||--o{ work_log_pay_events : "batch_id (FK, cascade)"
    users ||--o{ work_log_pay_events : "user_id / actor_id (FK, set null)"

    work_logs {
        serial id PK
        varchar user_id "users.id (legacy: no FK yet)"
        int hours
        int minutes
        timestamptz work_date "the day the work was done (Eastern)"
        int pay_batch_id FK "pay run containing this entry"
        boolean excluded_from_payroll "work log retained outside payroll"
        varchar entered_by_id FK "who typed it, when logged for someone else"
    }
    work_log_pay_batches {
        serial id PK
        varchar user_id FK "whose pay; NULL = older run covering everyone"
        date period_start
        date period_end
        date payday "scheduled payment initiation"
        date funds_expected_on "when money should land"
        varchar status "CHECK draft|approved|sent|initiated|paid; one draft at a time"
        boolean is_historical "catch-up run for pay made before tracking"
        varchar approved_by_id FK
        timestamptz approved_at
        varchar sent_by_id FK
        timestamptz sent_at "last successful report delivery"
        timestamptz send_claimed_at "send in flight (stops double sends)"
        text send_claim_token "owner of that claim"
        text approval_token "set by each approval; its snapshot/undo require it"
        timestamptz payment_recorded_at "first payment recorded; set = can't reopen"
    }
    work_log_pay_lines {
        serial id PK
        int batch_id FK "UNIQUE with user_id"
        varchar user_id FK
        int period_minutes "snapshot at approval"
        int backlog_minutes "earlier-period hours, snapshot"
        varchar status "CHECK pending|initiated|paid|issue"
        date initiated_on "actual; required when initiated"
        date paid_on "actual; required when paid"
        text issue_note "required when issue"
    }
    work_log_pay_events {
        serial id PK
        int batch_id FK
        varchar user_id FK "whose payment; NULL = whole run"
        varchar action "CHECK created|approved|reopened|report_sent|report_failed|initiated|paid|issue|reset"
        date effective_on "date the event says it happened"
        text note "source, error, recipients"
        text recipient "report_sent / report_failed: the address"
        varchar actor_id FK
        timestamptz created_at
    }
    work_log_timers {
        serial id PK
        varchar user_id "UNIQUE: one running or paused timer per person"
        timestamptz started_at
        timestamptz paused_at
        bigint paused_milliseconds
    }
```

| Table | One row is | Notes |
|---|---|---|
| `work_logs` | One stretch of work one person logged on one day | Weeks on the Work Log page run Sunday–Saturday. `pay_batch_id` identifies the pay run. An unassigned entry counts as outstanding unless `excluded_from_payroll` is set by a data correction. One column means an entry can never be in two runs. Entries in an approved (or later) run are locked: nobody can edit or delete them until the run is reopened (`isWorkLogLocked()` in `shared/auth-utils.ts`; the routes also guard the UPDATE/DELETE in SQL). Entries in a draft run stay editable, since approval takes the snapshot. Backdated entries keep their work date and just show as outstanding until a run picks them up. `status`, `approved_by` and `approved_at` are unused leftovers from a planned approval step; don't build on them. |
| `work_log_pay_batches` | One person's payroll for one pay period (or their hours marked as paid before the app tracked it). On screen this is "Payroll"; in code it's a "pay run" | Payroll goes one contractor at a time: `user_id` is whose hours the run holds, and the payer gets one email per person. Runs made before that have `user_id` NULL and cover everyone. Lifecycle: draft (entries selectable; at most one draft per person, by unique index on `COALESCE(user_id, '')`) → approved (lines snapshotted, entries locked) → sent (report delivered; `sent_at`/`sent_to`/`sent_by_id`) → initiated (every line initiated or paid) → paid (every line paid). `payday` and `funds_expected_on` are the scheduled dates, fixed at creation; actual dates live on the lines. The report goes as one email per recipient; each attempt is a `report_sent` or `report_failed` event with its address in `recipient`, `sent_to` lists only who actually got it, and a retry goes only to recipients still missing. A recipient is "still missing" when their attempts since the latest approval all failed: a later success for someone else doesn't hide it, and a failed "send again" to someone who already got it doesn't count. A failure leaves the status alone. `send_claimed_at` stops two sends at once; `send_claim_token` says which send holds it (it is renewed before each email, each email is given 2 minutes, and only its holder releases it). Re-sending to someone already delivered to needs an explicit resend. Recording any payment sets `payment_recorded_at` (never cleared); a run with it set can't be reopened. Draft entry changes and approval are serialized on the run's own row (see the header of `server/routes/work-log-pay.ts`). Approval is two statements: leaving draft (which sets `approval_token`), then the snapshot, which only runs while the row still has that token. Sending and payments wait for the snapshot (the run has lines). An approval that left draft over two minutes ago without a snapshot is "unfinished": approving again finishes it, or it can be reopened (catch-up runs too). Discarding a draft deletes the row and `ON DELETE SET NULL` returns its entries to outstanding. Reopening an approved/sent run with no payment ever recorded sends it back to draft, deletes its lines and clears the current delivery (the events keep the history); a run that was ever approved can't then be discarded, since that would delete its history. A catch-up run (`is_historical`) is approved straight to paid on the date given. |
| `work_log_pay_lines` | One person's hours and payment in one approved run | Snapshot taken at approval: hours inside the period and earlier-period hours, so later edits elsewhere can't change what was approved. Each person's payment is recorded separately: `initiated` (`initiated_on`), `paid` (`paid_on`; `initiated_on` kept), or `issue` (`issue_note`); CHECKs require the date or note. `user_id` restricts deletion: people with pay history are deactivated, not deleted. |
| `work_log_pay_events` | One thing that happened to a pay run | The audit trail: created, approved, reopened, each report delivery attempt (sent or failed, with the error), and each payment record (initiated, paid, issue, reset) with who recorded it, the date it says it happened and the source note. Append-only. |
| `work_log_timers` | A running "Start work" stopwatch | Exists while running or paused. Paused time is excluded from the elapsed total. Stopping it turns the tracked time into a `work_logs` row and removes the timer in one statement. |

---

## 10. Event requests and their child tables

`event_requests` is the main table: one row per request from a group. The
tables below hang off it. Links are foreign keys
(`migrations/20261213_event_domain_foreign_keys.sql` and earlier ones), each
with a deliberate delete rule:

- **CASCADE** for rows that mean nothing without their event or person
  (signups, "can't help" marks, alert state, edit locks).
- **SET NULL** for rows worth keeping on their own (a collection keeps its
  count, a reply keeps its text, a reminder or signup keeps the typed name).
- **RESTRICT** for history (comments, post-event notes, edit revisions):
  a user who wrote any of these can't be deleted; deactivate them instead.

Events are normally soft-deleted (`deleted_at`), so the event-side delete
rules only matter for a hard delete.

```mermaid
erDiagram
    event_requests ||--o{ event_volunteers : "event_request_id (cascade)"
    users ||--o{ event_volunteers : "volunteer_user_id (set null)"
    event_requests ||--o{ event_volunteer_declines : "event_request_id (cascade)"
    users ||--o{ event_volunteer_declines : "volunteer_user_id (cascade)"
    event_requests ||--o{ event_reminders : "event_request_id (cascade)"
    users ||--o{ event_reminders : "assigned_to_user_id (set null)"
    event_requests ||--o{ sandwich_collections : "event_request_id (set null)"
    event_requests ||--o{ event_collaboration_comments : "event_request_id (cascade)"
    users ||--o{ event_collaboration_comments : "user_id (restrict)"
    event_collaboration_comments ||--o{ event_collaboration_comments : "parent_comment_id (set null)"
    event_collaboration_comments ||--o{ event_collaboration_comment_likes : "comment_id (cascade)"
    users ||--o{ event_collaboration_comment_likes : "user_id (cascade)"
    event_requests ||--o{ event_post_event_notes : "event_request_id (cascade)"
    users ||--o{ event_post_event_notes : "user_id (restrict)"
    event_requests ||--o{ event_field_locks : "event_request_id (cascade)"
    users ||--o{ event_field_locks : "locked_by (cascade)"
    event_requests ||--o{ event_edit_revisions : "event_request_id (cascade)"
    users ||--o{ event_edit_revisions : "changed_by (restrict)"
    event_requests ||--o{ proposed_sheet_changes : "event_request_id (cascade)"
    event_requests ||--o{ tsp_contact_followups : "event_request_id (cascade)"
    users ||--o{ tsp_contact_followups : "tsp_contact_user_id (cascade)"
    event_requests ||--o{ email_logs : "event_id (set null)"
    users ||--o{ email_logs : "sent_by (set null)"
```

| Table | One row is | Notes |
|---|---|---|
| `event_requests` | One event request from a group | `status` has a CHECK limiting it to the values in `EVENT_STATUSES` (`shared/event-status-workflow.ts`). It limits values only: staff can still move any event to any status. Many `*_by` columns (`declined_by`, `deleted_by`, ...) hold user ids with no FK yet: rule 4 needs them renamed to `*_by_id` first, and the completed-event "Recorded By" box writes typed names into `actual_sandwich_count_recorded_by`. `assigned_*_ids` arrays and `assigned_van_driver_id` mix ids from several tables, so they can't be FKs (see section 2). |
| `event_volunteers` | One person signed up for one role at one event (Volunteer Hub) | `volunteer_name` / `volunteer_email` keep who it was if the user link is cleared. |
| `event_volunteer_declines` | One person saying they can't help with one event | So coordinators don't ask them again. Unique per event + person. |
| `event_reminders` | One follow-up to-do on an event | Older to-do list; no rows in production as of 2026-12-08. `completed_by` / `created_by` are legacy `*_by` columns with no FK. |
| `event_collaboration_comments` | One team comment on an event | `parent_comment_id` makes it a reply. Deleting a comment keeps its replies as top-level comments. |
| `event_collaboration_comment_likes` | One person's like on one comment | Unique per comment + person. |
| `event_post_event_notes` | One retrospective note on a completed event | Separate from comments (no replies or likes). |
| `event_field_locks` | One person currently editing one field of an event | Expires after a few minutes; stops two people overwriting each other. |
| `event_edit_revisions` | One field change on an event | Old and new value, who changed it, when. |
| `proposed_sheet_changes` | One change the app wants to write to a Google Sheet | Waits for a person to approve it before it's written. `proposed_by` / `reviewed_by` are legacy `*_by` names (FK, no delete rule yet). |
| `tsp_contact_followups` | One follow-up reminder sent to an event's TSP contact | Approaching-event and toolkit follow-ups; unique per event + contact + type. |
| `email_logs` | One email a team member sent to an event's contact from one of their saved templates | Written by `server/routes/user-email-templates.ts`. Subject, body and recipient as sent. `sent_by` is a legacy `*_by` name. |

## Application settings

The `app_settings` table stores application-wide key–value settings such as the annual sandwich goal. The setting key is the primary key. Each row records its most recent update time and editor.

## 11. Other tables (reference)

Every table in `shared/schema.ts` that isn't covered above, with what one row is. Most predate the schema rules, so their links to `users` and to each other live in app code (bare `*_by` / `user_id` text columns with no foreign key); `scripts/schema-integrity-baseline.json` lists those gaps. Read the table's definition in `shared/schema.ts` before relying on a column.

### System and infrastructure

| Table | One row is |
|---|---|
| `_migrations` | A migration file that has been run (`server/migrate.ts`). Never drop it: `db:push` would empty it and every migration would run again |
| `sessions` | A signed-in browser session (`connect-pg-simple`; `sid`, `sess`, `expire`) |
| `password_reset_tokens` | A password-reset or first-password link: the token, who it's for, when it expires and when it was used |
| `api_keys` | A key an outside app uses to call the API: a hash of the key, its first characters, permissions, expiry |
| `feature_flags` | A feature switch: on/off, or on for listed users, roles or a percentage |
| `audit_logs` | One recorded change: action, table, record id, old and new values (JSON text), who and when |
| `user_activity_logs` | One thing a user did in the app (page view, feature used, search), for usage analytics |
| `application_error_logs` | A server-side error (SMS, integrations, cron jobs, API), with severity and whether it was emailed |
| `client_error_logs` | A crash caught by the React error boundary: message, stack, page and user, and whether it was emailed |
| `user_issue_reports` | A "Report a problem" submission: what the user was doing, expected and actual result, page and record |
| `search_analytics` | One SmartSearch query: the text, result count, whether a result was clicked, time taken |
| `imported_external_ids` | An external id (e.g. a Google Sheet row id) that has ever been imported, so it's never imported again even if the record is deleted |

### Messaging and chat

The app has grown several separate messaging systems; each table belongs to one of them.

| Table | One row is |
|---|---|
| `conversations` | A conversation: direct, group or channel |
| `conversation_participants` | A user's membership in a conversation, with when they last read it |
| `messages` | A message in a conversation, optionally tied to a record (`context_type` / `context_id`), with edit, delete and reply fields |
| `message_recipients` | A message's delivery to one recipient, for read tracking |
| `message_likes` | A user liking a message |
| `chat_messages` | A message in one of the fixed team chat channels (`general`, `core-team`, `host`, `driver`, `recipient`) |
| `chat_message_likes` | A user liking a chat message |
| `chat_message_reads` | A user having read a chat message |
| `instant_messages` | A one-to-one direct message |
| `instant_message_likes` | An emoji reaction to a direct message |
| `email_messages` | A message in the in-app, inbox-style mail: sender, recipient, subject, read/starred/archived/trashed/draft flags, optional related record |
| `email_drafts` | A saved draft of an in-app mail message |
| `stream_users` | A user's Stream Chat identity (Stream's user id and token) |
| `stream_channels` | A user's access to a Stream Chat channel, with its folder and last-read time |
| `stream_messages` | This app's metadata on a Stream Chat message for one user (starred, draft, folder) |
| `stream_threads` | A Stream Chat thread: title, participants, reply count |
| `kudos_tracking` | Kudos one user sent another for a project or task (kept so the same kudos isn't sent twice) |

### Activities (threaded work items)

| Table | One row is |
|---|---|
| `activities` | A task, event, project, collection, message or kudos as one threaded item; replies point at their parent (`parent_id`, `root_id`) |
| `activity_participants` | A user's role on an activity (assignee, follower, mentioned, creator) and when they last read it |
| `activity_reactions` | A reaction (like, celebrate, helpful, …) to an activity |
| `activity_attachments` | A file attached to an activity |

### Notifications

| Table | One row is |
|---|---|
| `notifications` | An in-app notification for one user: title, message, priority, read/archived, link to the related record |
| `notification_preferences` | A user's delivery settings for one notification category or type: channels, frequency, quiet hours |
| `notification_rules` | A rule for when and how a kind of notification is delivered (batching, quiet hours, daily limits) |
| `notification_history` | One delivery attempt of a notification on one channel, and what the user did with it (opened, clicked, dismissed) |
| `notification_action_history` | An action a user took from a notification (approve, decline, mark complete, …), its result and any undo |
| `notification_analytics` | Delivery and engagement totals for one period, category, type and channel |
| `notification_ab_tests` | An A/B test of notification timing, content or channel |
| `user_notification_patterns` | A user's learned activity pattern (active hours and days, response time, preferred channels) |
| `alert_requests` | A user's request for a new kind of alert, with an admin's review |
| `announcements` | A banner announcement with a start and end date |
| `dismissed_announcements` | A user having dismissed a one-time announcement or popup |
| `tsp_contact_followups` | An automated reminder sent to an event's TSP contact, kept so the same reminder isn't sent twice |

### Email templates and logs

| Table | One row is |
|---|---|
| `email_template_sections` | One editable text section (greeting, intro, closing, …) of an HTML email template, with its default and current text |
| `user_email_templates` | A user's own subject and body for the new-organization and returning-contact emails |
| `email_logs` | An email sent from the event email composer: event, sender, recipient, subject, body, template |

### Projects, tasks and the team board

| Table | One row is |
|---|---|
| `projects` | A project: status, priority, category, assignees, dates, progress, budget |
| `archived_projects` | A completed project that was archived |
| `project_assignments` | A person on a project, as owner or support |
| `project_tasks` | A task, inside a project or standalone: status, priority, assignees, due date |
| `task_assignments` | A person assigned to a project task, as assignee or reviewer |
| `task_completions` | A person marking a task done, with optional notes |
| `project_comments` | A comment or update on a project |
| `project_documents` | A file uploaded to a project |
| `team_board_items` | A post on the team bulletin board (task, note or idea), with assignees and status |
| `team_board_assignments` | A person assigned to a team board item |
| `team_board_comments` | A comment on a team board item |
| `team_board_item_likes` | A user liking a team board item |
| `team_board_item_categories` | A team board item being in a category (item–category link) |
| `holding_zone_categories` | A category for team board items |

### Meetings and committees

| Table | One row is |
|---|---|
| `meetings` | A meeting (weekly, committee, core group, …): date, time, location, status |
| `agenda_items` | An item submitted for a meeting's agenda, in a section, with approval status |
| `compiled_agendas` | A meeting's assembled agenda: sections with their items, items deferred to next time |
| `agenda_sections` | One section of a compiled agenda and its items |
| `meeting_projects` | A project on a meeting's agenda: discussion points, decisions, outcome |
| `meeting_notes` | A note taken for a meeting, optionally about a project, optionally turned into a task |
| `meeting_minutes` | Uploaded or written minutes of a meeting, by committee |
| `committees` | A committee (Marketing, Grant, …) |
| `committee_memberships` | A user's membership of a committee and their role in it |
| `availability_slots` | A time range a team member marked as available or unavailable |

### Documents, files and resources

| Table | One row is |
|---|---|
| `documents` | An uploaded document, by category |
| `document_permissions` | One user's access (view, download, edit, admin) to one document, optionally expiring |
| `document_access_logs` | One view, download, upload, delete or share of a document |
| `confidential_documents` | A sensitive document only the listed email addresses can open |
| `dashboard_documents` | A document chosen to show on the dashboard, and its position |
| `hosted_files` | A downloadable file (toolkit, forms, guides), with a download count |
| `host_resources` | A document, image or link offered to hosts |
| `resources` | An entry in the Resources page: a file, link or Google Drive item, with pinning and usage counts |
| `resource_tags` | A tag for resources |
| `resource_tag_assignments` | A tag on a resource (resource–tag link) |
| `user_resource_favorites` | A user's favorite resource |
| `drive_links` | A link to a Google Drive item, with its icon |
| `google_sheets` | A Google Sheet registered in the app, with its embed and direct links |
| `promotion_graphics` | A social media graphic for hosts and volunteers to share, with when to use it |

### Organizations and outreach

| Table | One row is |
|---|---|
| `organizations` | A known organization (with department), its alternate names, addresses and email domains, for duplicate detection |
| `organization_engagement_scores` | An organization's engagement score and its parts (frequency, recency, volume, completion, consistency) |
| `ambassador_candidates` | An organization being considered as an ambassador, with outreach status and follow-ups |

### Collections, reports and planning

| Table | One row is |
|---|---|
| `authoritative_weekly_collections` | One location's sandwich total for one week, imported from the historical Excel tracker (2020–2025) |
| `weekly_reports` | A weekly sandwich count report: week ending, count, notes |
| `impact_reports` | A generated monthly, quarterly, annual or custom impact report: period, summary, full text, metrics |
| `user_collection_favorites` | A user starring a sandwich collection entry |
| `cooler_types` | A kind of cooler (e.g. "Large rolling cooler") |
| `cooler_inventory` | A count of one cooler type at one host home, as last reported |
| `expenses` | An expense with its receipt, for an event, a project or general use |
| `wishlist_suggestions` | A suggested Amazon wishlist item and its review |
| `yearly_calendar_items` | A planning item on the yearly calendar for a month, optionally with dates |
| `tracked_calendar_items` | A dated item to plan around, such as a school break or holiday |

### Feedback and onboarding

| Table | One row is |
|---|---|
| `suggestions` | A suggestion or feature request from a user, with status and votes |
| `suggestion_responses` | A reply on a suggestion, from an admin or the submitter (or an internal admin note) |
| `onboarding_challenges` | An onboarding challenge (a feature to try) and its points |
| `onboarding_progress` | A user having completed an onboarding challenge |
